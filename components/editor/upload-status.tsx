"use client";

import { useSyncExternalStore } from "react";

import { useAppIntl } from "#lib/hooks";
import { getApiErrorMessage } from "#lib/mutations";
import { emptyUploadProgress } from "#lib/uploads";
import type { UploadQueue } from "#lib/uploads";

import { Button } from "../ui/button";

const empty = () => emptyUploadProgress;
const subscribeEmpty = () => empty;

interface UploadStatusProps {
  queue: UploadQueue | null;
  disabled: boolean;
}

export const UploadStatus = ({ queue, disabled }: UploadStatusProps) => {
  const intl = useAppIntl();
  const progress = useSyncExternalStore(
    queue?.subscribe ?? subscribeEmpty,
    queue?.snapshot ?? empty,
    empty
  );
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
          <output className="m-0 text-destructive">
            {getApiErrorMessage(progress.error, {
              defaultMessageKey: "upload.incomplete",
            })(intl)}
          </output>
          <Button
            type="button"
            variant="outline"
            onClick={queue?.retry}
            disabled={disabled}
          >
            {intl.t("upload.retry")}
          </Button>
        </div>
      )}
    </div>
  );
};
