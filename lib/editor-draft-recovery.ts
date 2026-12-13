import type { Drafts } from "#components/editor/editor-state";

import {
  discardEditorDraft,
  encodeEditorDraft,
  readEditorDraft,
  resumeEditorDraft,
  saveEditorDraft,
} from "./editor-draft";
import type { DraftStatus } from "./editor-draft";
import { captureDraft, restoreDraft } from "./editor-draft-values";
import { ApiError } from "./mutations";
import type { UploadQueue } from "./uploads";

type Phase =
  | "checking"
  | "disabled"
  | "offer"
  | "active"
  | "conflict"
  | "expired"
  | "loadError";
type DraftError = "saveError" | "quota" | "resumeError" | "discardError";

interface RecoveryView {
  phase: Phase;
  busy?: boolean;
  error?: DraftError;
  status?: DraftStatus;
  missing?: ReturnType<typeof restoreDraft>;
}

export const initialRecovery: RecoveryView = { phase: "checking" };

const errorCode = (error: unknown) =>
  error instanceof ApiError ? error.code : undefined;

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
  private inFlight?: { id: string; keepalive: boolean };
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
    this.attempted = JSON.stringify(captureDraft(this.drafts));
    this.publish({ missing, phase: "active", status });
    this.watchQueues();
    this.watchExpiry(status);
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
    this.attempted = snapshot;
    const current = { id: crypto.randomUUID(), keepalive: leaving };
    const body = encodeEditorDraft(status, document, current.id, previous?.id);
    if (!body) {
      this.publish({ ...this.view, error: "quota" });
      return;
    }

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
          error:
            errorCode(error) === "upload_quota_exceeded"
              ? "quota"
              : "saveError",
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
    void this.flush(true, this.view.error === "saveError");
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
      const { available, discarded, document } =
        await resumeEditorDraft(status);
      this.activate(
        status,
        restoreDraft(this.drafts, document.editor, available, discarded)
      );
    } catch (error) {
      this.publish({
        ...this.view,
        busy: false,
        error: "resumeError",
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
            error: "discardError",
            phase: "offer",
            status: current,
          });
        }
      } catch {
        this.publish({ ...this.view, busy: false, error: "discardError" });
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
