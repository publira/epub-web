"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { initialRecovery, recoveryFor } from "#lib/editor-draft-recovery";
import type { EditorDraftRecovery } from "#lib/editor-draft-recovery";
import { useAppConfigPromise } from "#lib/hooks";

import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { useDrafts, useDraftState } from "./editor-state";

const serverSnapshot = () => initialRecovery;
const handleReload = () => window.location.reload();

interface RecoveryNoticeProps {
  recovery: EditorDraftRecovery;
  view: ReturnType<EditorDraftRecovery["snapshot"]>;
  expires: string;
}

/** True while an operation runs whose result would join the editor. */
const useEditorBusy = () => {
  const [building] = useDraftState("build.isSending", false);
  const [extracting] = useDraftState("extract.isSending", false);
  const [inspecting] = useDraftState("extract.inspecting", false);
  const [downloading] = useDraftState("extract.downloading", false);
  const [fileImport] = useDraftState<object | null>("build.fileImport", null);
  return (
    building || extracting || inspecting || downloading || fileImport !== null
  );
};

const DraftOffer = ({ recovery, view, expires }: RecoveryNoticeProps) => {
  const t = useClientMessages();
  const resumeWarning = useId();
  const { busy, error, status } = view;
  const editorBusy = useEditorBusy();
  const resumable = !status?.deleting && !view.incompatible;
  const handleResume = recovery.resume;
  const handleDiscard = recovery.discard;
  const handleContinue = recovery.continueWithoutRecovery;

  return (
    <Card className="grid gap-2 p-fluid-sm">
      <h2 className="m-0 text-lg font-medium">
        {t(status?.deleting ? "draft.deleting" : "draft.available")}
      </h2>
      <p className="m-0 text-sm">{t("draft.expires", { time: expires })}</p>
      {resumable && (
        <p className="m-0 text-sm" id={resumeWarning}>
          {t(editorBusy ? "draft.resumeWaiting" : "draft.resumeWarning")}
        </p>
      )}
      {view.incompatible && !status?.deleting && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {t("draft.incompatible")}
        </p>
      )}
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {t(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {resumable && (
          <Button
            aria-describedby={resumeWarning}
            disabled={busy || editorBusy}
            onClick={handleResume}
          >
            {t("draft.resume")}
          </Button>
        )}
        {!status?.deleting && (
          <Button disabled={busy} onClick={handleContinue} variant="outline">
            {t("draft.keepEditing")}
          </Button>
        )}
        <Button disabled={busy} onClick={handleDiscard} variant="destructive">
          {t(status?.deleting ? "draft.retry" : "draft.discard")}
        </Button>
      </div>
    </Card>
  );
};

const DraftSaveIssues = ({
  recovery,
  view,
}: Pick<RecoveryNoticeProps, "recovery" | "view">) => {
  const t = useClientMessages();
  const { error, missing } = view;
  const handleRetrySave = recovery.retrySave;
  if (!error && !missing?.missingFiles.length && !missing?.missingOutputs) {
    return null;
  }

  return (
    <Card className="grid gap-2 p-fluid-sm text-sm">
      {error && (
        <>
          <p role="alert" className="m-0 text-destructive">
            {t(error)}
          </p>
          <div>
            <Button onClick={handleRetrySave} size="sm" variant="outline">
              {t("draft.retry")}
            </Button>
          </div>
        </>
      )}
      {!!missing?.missingFiles.length && (
        <output>
          {t("draft.reselect", {
            files: new Intl.ListFormat(t.locale).format(missing.missingFiles),
          })}
        </output>
      )}
      {!!missing?.missingOutputs && (
        <output>{t("draft.missingOutputs")}</output>
      )}
    </Card>
  );
};

const useRecovery = () => {
  const recovery = recoveryFor(useDrafts());
  const view = useSyncExternalStore(
    recovery.subscribe,
    recovery.snapshot,
    serverSnapshot
  );
  return { recovery, view };
};

const isChoicePending = ({ phase }: RecoveryNoticeProps["view"]) =>
  phase === "offer" || phase === "loadError";

/** True while the editor waits for a decision about the saved draft. */
export const useDraftChoicePending = () => isChoicePending(useRecovery().view);

export const DraftRecovery = ({
  children,
  timeZone,
}: {
  children: ReactNode;
  timeZone: string;
}) => {
  const t = useClientMessages("draft");
  const config = useAppConfigPromise();
  const { recovery, view } = useRecovery();
  const { phase, status } = view;
  const handleRetryLoad = recovery.load;
  const handleContinue = recovery.continueWithoutRecovery;

  useEffect(() => {
    void recovery.start(config);
    window.addEventListener("pagehide", recovery.onPageHide);
    return () => window.removeEventListener("pagehide", recovery.onPageHide);
  }, [config, recovery]);

  const expires = status
    ? new Intl.DateTimeFormat(t.locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone,
      }).format(new Date(status.expires))
    : "";
  return (
    <>
      <output className="m-0 text-sm text-muted-foreground empty:sr-only">
        {phase === "checking" && t("checking")}
      </output>
      {phase === "offer" && (
        <DraftOffer expires={expires} recovery={recovery} view={view} />
      )}
      {phase === "active" && (
        <DraftSaveIssues recovery={recovery} view={view} />
      )}
      {phase === "loadError" && (
        <Card className="grid gap-2 p-fluid-sm">
          <p role="alert" className="m-0 text-sm">
            {t("loadError")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={handleRetryLoad}>{t("retry")}</Button>
            <Button onClick={handleContinue} variant="outline">
              {t("continue")}
            </Button>
          </div>
        </Card>
      )}
      {phase === "conflict" && (
        <Card className="grid gap-2 p-fluid-sm">
          <p role="alert" className="m-0 text-sm">
            {t("conflict")}
          </p>
          <div>
            <Button onClick={handleReload}>{t("reload")}</Button>
          </div>
        </Card>
      )}
      {phase === "expired" && (
        <Card className="grid gap-2 p-fluid-sm">
          <p role="alert" className="m-0 text-sm">
            {t("expired")}
          </p>
        </Card>
      )}
      <div className="relative grid gap-5" inert={isChoicePending(view)}>
        {phase === "active" && status?.saved && (
          <output className="absolute inset-x-0 bottom-full mb-1 truncate text-right text-xs/3 text-muted-foreground">
            {t("saved", { time: expires })}
          </output>
        )}
        {children}
      </div>
    </>
  );
};
