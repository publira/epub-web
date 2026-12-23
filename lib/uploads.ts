import { createLimiter, getSafeImageConcurrency, mapConcurrent } from "./async";
import {
  encryptInput,
  forgetProjectKey,
  getProjectKey,
} from "./input-encryption";
import { ApiError } from "./mutations";
import { postUpload } from "./upload-api";

export type UploadMode = "build" | "extract";

export interface UploadRefs {
  project: string;
  assets: string[];
  sources?: Record<string, string>;
}

export interface StoredImage {
  id: string;
  project: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  url: string;
  input?: true;
  /** The stored object is an envelope that only the project key opens. */
  encrypted?: true;
}

export type UploadSource = File | StoredImage;

interface Grant {
  id: string;
  url?: string;
  headers?: Record<string, string[]>;
  /** The envelope version the signed length is for. */
  encryption?: number;
}

type Prepare = (file: File) => Promise<File>;
type Status = "queued" | "uploading" | "confirmed" | "failed";

interface Entry {
  id: string;
  original: UploadSource;
  prepare: Prepare;
  file?: File;
  controller: AbortController;
  status: Status;
  requested: boolean;
  granted: boolean;
  loaded: number;
  error?: unknown;
}

interface RestoreUploadsOptions {
  missing?: string[];
  previous?: UploadQueue;
  preserved?: ReadonlySet<string>;
}

export interface UploadProgress {
  count: number;
  canDiscard: boolean;
  deleting: boolean;
  deletionFailed: boolean;
  deletionError?: unknown;
  complete: number;
  percent: number;
  failed: number;
  error?: unknown;
  files: UploadFileProgress[];
}

export interface UploadFileProgress {
  id: string;
  file: UploadSource;
  percent: number;
  status: Status;
  error?: unknown;
}

export const emptyUploadProgress: UploadProgress = {
  canDiscard: false,
  complete: 0,
  deleting: false,
  deletionFailed: false,
  count: 0,
  failed: 0,
  files: [],
  percent: 0,
};

const batchSize = 16;
const putConcurrency = 4;

const incomplete = () =>
  new ApiError("upload_incomplete", "One or more uploads are incomplete.");

const put = async (
  grant: Grant,
  body: Blob,
  signal: AbortSignal,
  progress: (loaded: number) => void
): Promise<void> => {
  if (!grant.url || signal.aborted) {
    return;
  }
  const done = Promise.withResolvers<undefined>();
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();
  xhr.open("PUT", grant.url);
  for (const [key, values] of Object.entries(grant.headers ?? {})) {
    xhr.setRequestHeader(key, values.join(", "));
  }
  xhr.upload.addEventListener("progress", (event) => progress(event.loaded));
  xhr.timeout = 5 * 60_000;
  xhr.addEventListener(
    "loadend",
    () => {
      // The server verifies success even if the PUT response was lost.
      done.resolve(undefined);
    },
    { once: true }
  );
  signal.addEventListener("abort", abort, { once: true });
  try {
    xhr.send(body);
    await done.promise;
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

const withPutSlot = createLimiter(() => putConcurrency);
// Encrypting holds a whole image and its ciphertext in memory, so it follows
// the limit for image work, which is lower on mobile devices.
const withEncryptionSlot = createLimiter(getSafeImageConcurrency);

export class UploadQueue {
  private readonly mode: UploadMode;
  private readonly listeners = new Set<() => void>();
  private readonly discards = new Map<string, string[]>();
  private readonly retainedProjects = new Set<string>();
  private readonly encryptedProjects = new Set<string>();
  private cleanup = {
    deletions: new Map<string, { error: unknown } | null>(),
    publish: () => this.publish(),
  };
  private entries: Entry[] = [];
  private project?: string;
  private projectUsed = false;
  private running?: Promise<void>;
  private progress = emptyUploadProgress;

  constructor(mode: UploadMode) {
    this.mode = mode;
  }

  static restore(
    mode: UploadMode,
    project: string | undefined,
    files: StoredImage[],
    retained: readonly string[],
    { missing = [], previous, preserved }: RestoreUploadsOptions = {}
  ) {
    const queue = new UploadQueue(mode);
    if (previous) {
      // Keep cleanup retryable in the restored editor while its uploads run independently.
      queue.cleanup = previous.cleanup;
      queue.cleanup.publish = () => queue.publish();
      previous.discardAll(preserved);
    }
    queue.project = project;
    for (const file of files) {
      if (file.encrypted) {
        queue.encryptedProjects.add(file.project);
      }
    }
    queue.sync(files, (file) => Promise.resolve(file));
    queue.projectUsed = project !== undefined;
    if (project && missing.length > 0) {
      queue.discards.set(project, missing);
    }
    for (const id of retained) {
      if (id !== queue.project) {
        queue.retainedProjects.add(id);
      }
    }
    queue.publish();
    return queue;
  }

  containsProject(project: string) {
    return this.project === project || this.retainedProjects.has(project);
  }

  draftState() {
    return {
      files: this.progress.files,
      project: this.project,
      retained: [...this.retainedProjects],
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.progress;

  private publish() {
    let complete = 0;
    let failed = 0;
    let loaded = 0;
    let size = 0;
    let error: unknown;
    const files = this.entries.map((entry): UploadFileProgress => {
      const bytes = Math.max(1, entry.file?.size ?? entry.original.size);
      size += bytes;
      const uploaded =
        entry.status === "confirmed" ? bytes : Math.min(entry.loaded, bytes);
      loaded += uploaded;
      if (entry.status === "confirmed") {
        complete += 1;
      }
      if (entry.status === "failed") {
        failed += 1;
        error ??= entry.error;
      }
      return {
        error: entry.error,
        file: entry.original,
        id: entry.id,
        percent: Math.round((uploaded / bytes) * 100),
        status: entry.status,
      };
    });
    const deletions = [...this.cleanup.deletions.values()];
    const failedDeletion = deletions.find((deletion) => deletion !== null);
    this.progress = {
      canDiscard: this.project !== undefined || this.retainedProjects.size > 0,
      complete,
      deleting: deletions.includes(null),
      deletionFailed: failedDeletion !== undefined,
      deletionError: failedDeletion?.error,
      count: this.entries.length,
      error,
      failed,
      files,
      percent: size === 0 ? 0 : Math.round((loaded / size) * 100),
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  sync(files: readonly UploadSource[], prepare: Prepare) {
    if (
      files.length === this.entries.length &&
      files.every((file, i) => file === this.entries[i].original)
    ) {
      return;
    }
    if (files.length === 0) {
      this.reset();
      return;
    }

    this.project ??= crypto.randomUUID();
    const available = new Map<UploadSource, Entry[]>();
    for (const entry of this.entries) {
      const matches = available.get(entry.original) ?? [];
      matches.push(entry);
      available.set(entry.original, matches);
    }
    this.entries = files.map(
      (file) =>
        available.get(file)?.shift() ?? {
          controller: new AbortController(),
          granted: false,
          id: "project" in file ? file.id : crypto.randomUUID(),
          loaded: 0,
          original: file,
          prepare,
          requested: "project" in file && file.input === true,
          status: "project" in file ? "confirmed" : "queued",
        }
    );
    const removed = this.discards.get(this.project) ?? [];
    for (const matches of available.values()) {
      for (const entry of matches) {
        entry.controller.abort();
        if (entry.requested) {
          removed.push(entry.id);
        }
      }
    }
    if (removed.length > 0) {
      this.discards.set(this.project, removed);
    }
    this.publish();
    this.start();
  }

  reset(discard = true) {
    const { project } = this;
    if (!project) {
      return;
    }
    if (this.projectUsed) {
      if (discard) {
        void this.deleteProject(project);
      } else {
        this.retainedProjects.add(project);
      }
    }
    this.discards.delete(project);
    for (const entry of this.entries) {
      entry.controller.abort();
    }
    this.project = undefined;
    this.projectUsed = false;
    this.entries = [];
    this.publish();
  }

  discardAll = (preserved?: ReadonlySet<string>) => {
    this.reset(!(this.project && preserved?.has(this.project)));
    for (const project of this.retainedProjects) {
      if (!preserved?.has(project)) {
        void this.deleteProject(project);
      }
    }
    this.retainedProjects.clear();
    this.publish();
  };

  retryDeletion = () => {
    for (const [project, state] of this.cleanup.deletions) {
      if (state !== null) {
        void this.deleteProject(project);
      }
    }
    this.publish();
  };

  private async deleteProject(project: string) {
    this.cleanup.deletions.set(project, null);
    forgetProjectKey(project);
    try {
      await postUpload("/discard", { assets: [], project });
      this.cleanup.deletions.delete(project);
    } catch (error) {
      this.cleanup.deletions.set(project, { error });
    } finally {
      this.cleanup.publish();
    }
  }

  retry = (id?: string) => {
    for (const entry of this.entries) {
      if (entry.status === "failed" && (id === undefined || entry.id === id)) {
        entry.status = "queued";
        entry.loaded = 0;
        entry.error = undefined;
      }
    }
    this.publish();
    this.start();
  };

  async ready(): Promise<UploadRefs> {
    const { entries } = this;
    const { project } = this;
    if (!project || entries.length === 0) {
      throw incomplete();
    }
    while (this.running) {
      await this.running; // oxlint-disable-line eslint/no-await-in-loop -- wait for all scheduled batches
    }
    if (entries !== this.entries || project !== this.project) {
      throw incomplete();
    }
    const pending = entries.find((entry) => entry.status !== "confirmed");
    if (pending) {
      throw pending.error ?? incomplete();
    }
    const sources = Object.fromEntries(
      entries.flatMap(({ original }) =>
        "project" in original && !original.input
          ? [[original.id, original.project]]
          : []
      )
    );
    this.projectUsed = true;
    this.publish();
    return {
      assets: entries.map((entry) => entry.id),
      project,
      ...(Object.keys(sources).length > 0 ? { sources } : {}),
    };
  }

  private start() {
    this.running ??= Promise.resolve()
      .then(() => this.drain())
      .finally(() => {
        this.running = undefined;
        if (this.entries.some((entry) => entry.status === "queued")) {
          this.start();
        }
      });
  }

  private static async discard(project: string, assets: string[]) {
    for (let i = 0; i < assets.length; i += batchSize) {
      await postUpload("/discard", {
        assets: assets.slice(i, i + batchSize),
        project,
      }); // oxlint-disable-line eslint/no-await-in-loop -- order discards before replacement grants
    }
  }

  private fail(entries: Entry[], error: unknown) {
    for (const entry of entries) {
      if (!entry.controller.signal.aborted && entry.status !== "confirmed") {
        entry.error = error;
        entry.status = "failed";
      }
    }
    this.publish();
  }

  private async drain() {
    // Discards and grants for a project run in order so replacing a file can
    // free its active slot even when an older PUT is still reaching storage.
    /* oxlint-disable eslint/no-await-in-loop -- serialize management operations for the project */
    while (true) {
      const pending = this.discards.entries().next();
      if (!pending.done) {
        const [project, assets] = pending.value;
        this.discards.delete(project);
        try {
          await UploadQueue.discard(project, assets);
        } catch (error) {
          if (project === this.project) {
            const newer = this.discards.get(project) ?? [];
            this.discards.set(project, [...assets, ...newer]);
            this.fail(
              this.entries.filter((entry) => entry.status === "queued"),
              error
            );
            return;
          }
        }
        continue;
      }

      const { project } = this;
      const queued = this.entries.filter((entry) => entry.status === "queued");
      const [first] = queued;
      if (!(project && first)) {
        return;
      }
      const batch = queued
        .filter((entry) => entry.granted === first.granted)
        .slice(0, batchSize);
      await this.uploadBatch(project, batch, first.granted);
    }
    /* oxlint-enable eslint/no-await-in-loop */
  }

  private async uploadBatch(
    project: string,
    batch: Entry[],
    renewing: boolean
  ) {
    await mapConcurrent(batch, getSafeImageConcurrency(), async (entry) => {
      try {
        if (!("project" in entry.original)) {
          entry.file ??= await entry.prepare(entry.original);
        }
      } catch (error) {
        this.fail([entry], error);
      }
    });
    const prepared = batch.filter(
      (entry): entry is Entry & { file: File } =>
        Boolean(entry.file) && !entry.controller.signal.aborted
    );
    if (prepared.length === 0) {
      return;
    }

    try {
      if (renewing) {
        await this.confirm(project, prepared);
      }
      const pending = prepared.filter(
        (entry) =>
          entry.status !== "confirmed" && !entry.controller.signal.aborted
      );
      if (pending.length === 0) {
        return;
      }
      for (const entry of pending) {
        entry.requested = true;
        this.projectUsed = true;
        entry.status = "uploading";
      }
      this.publish();
      const grants = renewing
        ? await postUpload<Grant[]>("/renew", {
            assets: pending.map(({ id }) => id),
            project,
          })
        : await postUpload<Grant[]>("", {
            files: pending.map(({ id, file }) => ({
              id,
              name: file.name,
              size: file.size,
            })),
            mode: this.mode,
            project,
          });
      const byID = new Map(grants.map((grant) => [grant.id, grant]));
      if (grants.some(({ encryption }) => encryption)) {
        this.encryptedProjects.add(project);
        await getProjectKey(project);
      }
      await mapConcurrent(pending, putConcurrency, (entry) =>
        withPutSlot(async () => {
          const grant = byID.get(entry.id);
          if (grant) {
            entry.granted = true;
            const { signal } = entry.controller;
            const body = await this.getBody(project, grant, entry);
            if (body) {
              await put(grant, body, signal, (loaded) => {
                entry.loaded = loaded;
                this.publish();
              });
            }
          }
        })
      );
      await this.confirm(project, pending);
      this.fail(pending, incomplete());
    } catch (error) {
      this.fail(prepared, error);
    }
  }

  /** Returns nothing for a file that must not or cannot be sent. */
  private async getBody(
    project: string,
    grant: Grant,
    { controller, file, id }: Entry & { file: File }
  ): Promise<Blob | null> {
    if (!grant.url || controller.signal.aborted) {
      return null;
    }
    if (!grant.encryption) {
      // During a rolling upgrade, a server that predates encryption can renew
      // a grant without asking for it. Never answer that with a plain image.
      return this.encryptedProjects.has(project) ? null : file;
    }
    try {
      return await withEncryptionSlot(async () =>
        controller.signal.aborted
          ? null
          : await encryptInput(file, { id, project }, grant.encryption)
      );
    } catch {
      // Leave the file unconfirmed, so it fails alone and can be retried.
      return null;
    }
  }

  private async confirm(project: string, entries: Entry[]) {
    const active = entries.filter((entry) => !entry.controller.signal.aborted);
    if (active.length === 0) {
      return;
    }
    const ids = await postUpload<string[]>("/confirm", {
      assets: active.map(({ id }) => id),
      project,
    });
    const confirmed = new Set(ids);
    for (const entry of active) {
      if (confirmed.has(entry.id)) {
        entry.status = "confirmed";
      }
    }
    this.publish();
  }
}
