"use client";

import { useSyncExternalStore } from "react";

import { useAppIntl } from "#lib/hooks";
import { ApiError, getApiErrorMessage } from "#lib/mutations";
import { emptyUploadProgress } from "#lib/uploads";
import type { UploadFileProgress, UploadQueue } from "#lib/uploads";

import { Button } from "../ui/button";

const empty = () => emptyUploadProgress;
const subscribeEmpty = () => empty;

interface UploadFeedbackProps {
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

export const FileUploadBar = ({
  progress,
}: {
  progress?: UploadFileProgress;
}) => {
  const { t } = useAppIntl();
  if (progress?.status !== "queued" && progress?.status !== "uploading") {
    return null;
  }

  return (
    <progress
      aria-label={t("upload.fileLabel", { name: progress.file.name })}
      className="pointer-events-none absolute inset-x-0 top-0 z-10 h-1 w-full appearance-none rounded-t-control border-0 bg-success/10 forced-colors:appearance-auto [&::-moz-progress-bar]:bg-success/45 [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-success/45"
      max={100}
      value={progress.percent}
    />
  );
};

export const UploadFeedback = ({
  queue,
  disabled,
  showError = true,
}: UploadFeedbackProps) => {
  const intl = useAppIntl();
  const progress = useUploadProgress(queue);

  return (
    <>
      <output aria-live="polite" aria-atomic="true" className="sr-only">
        {(progress.complete > 0 || progress.failed > 0) &&
          intl.t("upload.summary", {
            complete: progress.complete,
            failed: progress.failed,
            total: progress.count,
          })}
      </output>
      {progress.failed > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {showError && (
            <output className="m-0 text-destructive">
              {getApiErrorMessage(progress.error, "upload.incomplete")(intl)}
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
    </>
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
  const intl = useAppIntl();
  const { t } = intl;
  const { canDiscard, deleting, deletionError, deletionFailed } =
    useUploadProgress(queue);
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
            {deletionError instanceof ApiError &&
            (deletionError.code === "upload_rate_limit" ||
              deletionError.code === "upload_request_limit")
              ? getApiErrorMessage(deletionError, "upload.deletionFailed")(intl)
              : t("upload.deletionFailed")}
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

interface FileUploadErrorProps {
  progress: UploadFileProgress;
  disabled: boolean;
  onRetry: () => void;
}

export const FileUploadError = ({
  progress,
  disabled,
  onRetry,
}: FileUploadErrorProps) => {
  const intl = useAppIntl();
  return (
    <div className="grid gap-1 text-xs">
      <output className="text-destructive">
        {getApiErrorMessage(progress.error, "upload.incomplete")(intl)}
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
    </div>
  );
};
