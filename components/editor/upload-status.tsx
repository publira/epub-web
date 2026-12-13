"use client";

import { useSyncExternalStore } from "react";

import { useAppIntl } from "#lib/hooks";
import { getApiErrorMessage } from "#lib/mutations";
import { emptyUploadProgress } from "#lib/uploads";
import type { UploadFileProgress, UploadQueue } from "#lib/uploads";

import { Button } from "../ui/button";

const empty = () => emptyUploadProgress;
const subscribeEmpty = () => empty;

interface UploadStatusProps {
  queue: UploadQueue | null;
  disabled: boolean;
  showError?: boolean;
}

export const useUploadProgress = (queue: UploadQueue | null) =>
  useSyncExternalStore(
    queue?.subscribe ?? subscribeEmpty,
    queue?.snapshot ?? empty,
    empty
  );

export const UploadStatus = ({
  queue,
  disabled,
  showError = true,
}: UploadStatusProps) => {
  const intl = useAppIntl();
  const progress = useUploadProgress(queue);
  if (progress.count === 0) {
    return null;
  }

  return (
    <div className="grid gap-1 text-sm">
      <p aria-live="polite" className="m-0 text-muted-foreground">
        {intl.t("upload.progress", {
          complete: progress.complete,
          total: progress.count,
        })}
      </p>
      <progress
        aria-label={intl.t("upload.label")}
        className="w-full"
        max={100}
        value={progress.percent}
      />
      {progress.failed > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {showError && (
            <output className="m-0 text-destructive">
              {getApiErrorMessage(progress.error, {
                defaultMessageKey: "upload.incomplete",
              })(intl)}
            </output>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => queue?.retry()}
            disabled={disabled}
          >
            {intl.t("upload.retry")}
          </Button>
        </div>
      )}
    </div>
  );
};

interface DiscardUploadsProps {
  queue: UploadQueue | null;
  disabled: boolean;
  onDiscard: () => void;
}

export const DiscardUploads = ({
  queue,
  disabled,
  onDiscard,
}: DiscardUploadsProps) => {
  const { t } = useAppIntl();
  const { canDiscard, deleting, deletionFailed } = useUploadProgress(queue);
  if (!(canDiscard || deleting || deletionFailed)) {
    return null;
  }

  return (
    <div className="grid gap-2 text-sm">
      {canDiscard && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={onDiscard}
        >
          {t("upload.discardProject")}
        </Button>
      )}
      {deleting && (
        <output className="text-muted-foreground">
          {t("upload.deleting")}
        </output>
      )}
      {deletionFailed && (
        <div className="flex flex-wrap items-center gap-2">
          <output className="text-destructive">
            {t("upload.deletionFailed")}
          </output>
          <Button
            type="button"
            variant="outline"
            onClick={() => queue?.retryDeletion()}
          >
            {t("upload.retryDeletion")}
          </Button>
        </div>
      )}
    </div>
  );
};

interface FileUploadStatusProps {
  progress: UploadFileProgress;
  disabled: boolean;
  onRetry: () => void;
}

export const FileUploadStatus = ({
  progress,
  disabled,
  onRetry,
}: FileUploadStatusProps) => {
  const intl = useAppIntl();
  return (
    <div className="grid gap-1 text-xs">
      <progress
        aria-label={intl.t("upload.fileLabel", { name: progress.file.name })}
        className="w-full"
        max={100}
        value={progress.percent}
      />
      {progress.status === "failed" && (
        <>
          <output className="text-destructive">
            {getApiErrorMessage(progress.error, {
              defaultMessageKey: "upload.incomplete",
            })(intl)}
          </output>
          <Button
            aria-label={intl.t("upload.retryFile", {
              name: progress.file.name,
            })}
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={onRetry}
          >
            {intl.t("upload.retryOne")}
          </Button>
        </>
      )}
    </div>
  );
};
