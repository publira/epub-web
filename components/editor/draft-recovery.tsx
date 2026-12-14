"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { initialRecovery, recoveryFor } from "#lib/editor-draft-recovery";
import type { EditorDraftRecovery } from "#lib/editor-draft-recovery";
import { useAppConfigPromise } from "#lib/hooks";

import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { useDrafts } from "./editor-state";

const serverSnapshot = () => initialRecovery;
const handleReload = () => window.location.reload();

interface RecoveryNoticeProps {
  recovery: EditorDraftRecovery;
  view: ReturnType<EditorDraftRecovery["snapshot"]>;
  expires: string;
}

const DraftOffer = ({ recovery, view, expires }: RecoveryNoticeProps) => {
  const tError = useTranslations();
  const t = useTranslations("draft");
  const { busy, error, status } = view;
  const handleResume = recovery.resume;
  const handleDiscard = recovery.discard;

  return (
    <Card className="grid gap-2 p-fluid-sm">
      <h2 className="m-0 text-lg font-medium">
        {t(status?.deleting ? "deleting" : "available")}
      </h2>
      <p className="m-0 text-sm">{t("expires", { time: expires })}</p>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {tError(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!status?.deleting && (
          <Button disabled={busy} onClick={handleResume}>
            {t("resume")}
          </Button>
        )}
        <Button disabled={busy} onClick={handleDiscard} variant="destructive">
          {t(status?.deleting ? "retry" : "discard")}
        </Button>
      </div>
    </Card>
  );
};

const DraftSaveIssues = ({
  recovery,
  view,
}: Pick<RecoveryNoticeProps, "recovery" | "view">) => {
  const t = useTranslations();
  const format = useFormatter();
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
          {t("draft.reselect", { files: format.list(missing.missingFiles) })}
        </output>
      )}
      {!!missing?.missingOutputs && (
        <output>{t("draft.missingOutputs")}</output>
      )}
    </Card>
  );
};

export const DraftRecovery = ({ children }: { children: ReactNode }) => {
  const t = useTranslations("draft");
  const format = useFormatter();
  const config = useAppConfigPromise();
  const recovery = recoveryFor(useDrafts());
  const view = useSyncExternalStore(
    recovery.subscribe,
    recovery.snapshot,
    serverSnapshot
  );
  const { phase, status } = view;
  const handleRetryLoad = recovery.load;
  const handleContinue = recovery.continueWithoutRecovery;

  useEffect(() => {
    void recovery.start(config);
    window.addEventListener("pagehide", recovery.onPageHide);
    return () => window.removeEventListener("pagehide", recovery.onPageHide);
  }, [config, recovery]);

  const expires = status
    ? format.dateTime(new Date(status.expires), {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
  return (
    <>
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
      <div
        className="relative grid gap-5"
        inert={
          phase === "checking" || phase === "offer" || phase === "loadError"
        }
      >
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
