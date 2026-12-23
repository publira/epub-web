import * as z from "zod";

import {
  discardEditorDraft,
  encodeEditorDraft,
  readEditorDraft,
  resumeEditorDraft,
  saveEditorDraft,
} from "./editor-draft";
import type { DraftStatus, DraftWrite } from "./editor-draft";
import { captureDraft, restoreDraft } from "./editor-draft-values";
import type { Drafts } from "./editor-drafts";
import { ApiError } from "./mutations";
import type { UploadQueue } from "./uploads";

type Phase =
  | "idle"
  | "checking"
  | "disabled"
  | "offer"
  | "active"
  | "conflict"
  | "expired"
  | "loadError";
type DraftError =
  | "draft.saveError"
  | "draft.quota"
  | "draft.resumeError"
  | "draft.discardError"
  | "upload.keyUnavailable"
  | "upload.rate"
  | "upload.requestLimit";

interface RecoveryView {
  phase: Phase;
  busy?: boolean;
  error?: DraftError;
  /** The saved draft does not match the editor schema, so only discarding it helps. */
  incompatible?: boolean;
  status?: DraftStatus;
  missing?: ReturnType<typeof restoreDraft>;
}

export const initialRecovery: RecoveryView = { phase: "idle" };

const errorCode = (error: unknown) =>
  error instanceof ApiError ? error.code : undefined;

const draftErrorMessage = (
  error: unknown,
  fallback: DraftError
): DraftError => {
  switch (errorCode(error)) {
    case "upload_quota_exceeded": {
      return "draft.quota";
    }
    case "upload_key_unavailable": {
      return "upload.keyUnavailable";
    }
    case "upload_rate_limit": {
      return "upload.rate";
    }
    case "upload_request_limit": {
      return "upload.requestLimit";
    }
    default: {
      return fallback;
    }
  }
};

const failurePhase = (error: unknown) => {
  switch (errorCode(error)) {
    case "draft_conflict":
    case "upload_not_found": {
      return "conflict";
    }
    case "upload_session_expired": {
      return "expired";
    }
    default: {
      return null;
    }
  }
};

/** Owns one browser tab's revision and serializes its writes across remounts. */
export class EditorDraftRecovery {
  private readonly drafts: Drafts;
  private readonly listeners = new Set<() => void>();
  private readonly queues = new Map<UploadQueue, () => void>();
  private view = initialRecovery;
  private started = false;
  private inFlight?: DraftWrite;
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private attempted = "";

  constructor(drafts: Drafts) {
    this.drafts = drafts;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.view;

  private publish(view: RecoveryView) {
    this.view = view;
    for (const listener of this.listeners) {
      listener();
    }
  }

  async start(config: Promise<{ directUploads?: boolean }>) {
    if (this.started) {
      return;
    }
    this.started = true;
    try {
      const { directUploads } = await config;
      if (!directUploads) {
        this.continueWithoutRecovery();
        return;
      }
      this.drafts.subscribe(() => {
        this.watchQueues();
        this.scheduleSave();
      });
      await this.load();
    } catch {
      this.publish({ phase: "loadError" });
    }
  }

  load = async () => {
    this.publish({ phase: "checking" });
    try {
      const status = await readEditorDraft();
      if (status.saved || status.deleting) {
        this.publish({ phase: "offer", status });
        this.watchExpiry(status);
      } else {
        this.activate(status);
      }
    } catch (error) {
      this.publish({ phase: failurePhase(error) ?? "loadError" });
    }
  };

  continueWithoutRecovery = () => {
    this.publish({ phase: "disabled" });
  };

  private activate(
    status: DraftStatus,
    missing?: ReturnType<typeof restoreDraft>
  ) {
    const snapshot = JSON.stringify(captureDraft(this.drafts));
    this.attempted = status.saved ? snapshot : "null";
    this.publish({ missing, phase: "active", status });
    this.watchQueues();
    this.watchExpiry(status);
    if (this.attempted !== snapshot) {
      // Start from the empty server draft so edits made while checking are saved.
      this.scheduleSave();
    }
  }

  private watchExpiry(status: DraftStatus) {
    clearTimeout(this.expiry);
    this.expiry = setTimeout(
      () => this.publish({ ...this.view, phase: "expired" }),
      Math.max(0, Date.parse(status.expires) - Date.now())
    );
  }

  private watchQueues() {
    const current = ["build.uploads", "extract.uploads"].flatMap((key) => {
      const queue = this.drafts.get(key) as UploadQueue | undefined;
      return queue ? [queue] : [];
    });
    for (const [queue, unsubscribe] of this.queues) {
      if (!current.includes(queue)) {
        unsubscribe();
        this.queues.delete(queue);
      }
    }
    for (const queue of current) {
      if (!this.queues.has(queue)) {
        this.queues.set(queue, queue.subscribe(this.scheduleSave));
      }
    }
  }

  private scheduleSave = () => {
    if (!this.inFlight && this.view.phase === "active") {
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        void this.flush(false);
      }, 450);
    }
  };

  private async flush(leaving: boolean, retry = false) {
    const { status, phase } = this.view;
    const previous = this.inFlight;
    if (
      !status ||
      phase !== "active" ||
      (previous && (!leaving || previous.keepalive))
    ) {
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    const document = captureDraft(this.drafts);
    const snapshot = JSON.stringify(document);
    if (snapshot === this.attempted && !retry && !previous) {
      return;
    }
    const current = { id: crypto.randomUUID(), keepalive: leaving };
    const body = encodeEditorDraft(status, document, current, previous?.id);
    if (!body) {
      if (leaving) {
        // The last ordinary save stays recoverable. If the page returns from
        // the back/forward cache, an ordinary save picks up these edits.
        this.scheduleSave();
        return;
      }
      this.attempted = snapshot;
      this.publish({ ...this.view, error: "draft.quota" });
      return;
    }
    this.attempted = snapshot;

    // A normal request may be canceled when the page navigates away. Hand
    // off the newest snapshot even while that earlier request is pending.
    this.inFlight = current;
    try {
      const saved = await saveEditorDraft(body, leaving);
      if (this.inFlight === current && this.view.phase === "active") {
        this.publish({ ...this.view, error: undefined, status: saved });
      }
    } catch (error) {
      const next = failurePhase(error);
      if (this.inFlight === current && this.view.phase === "active") {
        this.publish({
          ...this.view,
          error: draftErrorMessage(error, "draft.saveError"),
          phase: next ?? "active",
        });
      }
    } finally {
      if (this.inFlight === current) {
        this.inFlight = undefined;
        this.scheduleSave();
      }
    }
  }

  onPageHide = () => {
    const { error } = this.view;
    void this.flush(
      true,
      error === "draft.saveError" || error === "upload.rate"
    );
  };

  retrySave = () => {
    void this.flush(false, true);
  };

  resume = async () => {
    const { status, phase, busy } = this.view;
    if (!status?.saved || phase !== "offer" || busy) {
      return;
    }
    this.publish({ ...this.view, busy: true, error: undefined });
    try {
      const { available, discarded, document, encrypted } =
        await resumeEditorDraft(status);
      const savedProjects = new Set([
        ...(document.projects ?? []),
        ...(document.refs ?? []).map(({ project }) => project),
      ]);
      this.activate(
        status,
        restoreDraft(this.drafts, document.editor, available, discarded, {
          encrypted,
          savedProjects,
        })
      );
    } catch (error) {
      if (error instanceof z.ZodError) {
        // Parsing the same document again fails the same way, so a retry
        // cannot help.
        this.publish({ ...this.view, busy: false, incompatible: true });
        return;
      }
      this.publish({
        ...this.view,
        busy: false,
        error: draftErrorMessage(error, "draft.resumeError"),
        phase: failurePhase(error) ?? "offer",
      });
    }
  };

  discard = async () => {
    const { status, phase, busy } = this.view;
    if (!status || phase !== "offer" || busy) {
      return;
    }
    this.publish({ ...this.view, busy: true, error: undefined });
    try {
      this.activate(await discardEditorDraft(status));
    } catch (error) {
      const next = failurePhase(error);
      if (next) {
        this.publish({ ...this.view, busy: false, phase: next });
        return;
      }
      const message = draftErrorMessage(error, "draft.discardError");
      // Deletion might already be committed. Reload the revision and give the
      // user a way to retry any cleanup that remains.
      try {
        const current = await readEditorDraft();
        if (current.scope !== status.scope) {
          this.publish({ phase: "expired" });
        } else if (!current.saved && !current.deleting) {
          this.activate(current);
        } else {
          this.publish({
            error: message,
            incompatible:
              this.view.incompatible && current.revision === status.revision,
            phase: "offer",
            status: current,
          });
        }
      } catch {
        this.publish({ ...this.view, busy: false, error: message });
      }
    }
  };
}

const instances = new WeakMap<Drafts, EditorDraftRecovery>();

export const recoveryFor = (drafts: Drafts) => {
  let recovery = instances.get(drafts);
  if (!recovery) {
    recovery = new EditorDraftRecovery(drafts);
    instances.set(drafts, recovery);
  }
  return recovery;
};
