"use client";

import { cn } from "cn";
import { Suspense, useId } from "react";
import type { ComponentProps, ReactNode } from "react";

import { LimitNotes } from "#components/limit-notes";
import type { LimitKind } from "#components/limit-notes";
import { FilePicker } from "#components/ui/file-picker";
import { InfoPopover } from "#components/ui/info-popover";
import { Skeleton } from "#components/ui/skeleton";
import { useAppConfig, useAppIntl } from "#lib/hooks";

interface UploadPickerProps extends Omit<
  ComponentProps<typeof FilePicker>,
  "helperText"
> {
  /** Another way to choose files, next to the drop target. */
  action?: ReactNode;
  error?: string;
  hasSelection: boolean;
  help: ReactNode;
  id: string;
  label: string;
  limitKinds: readonly LimitKind[];
  limitTitle: string;
  selected: string;
  uploadBar?: ReactNode;
}

const UploadPickerContent = ({
  action,
  className,
  error,
  hasSelection,
  help,
  id,
  label,
  limitKinds,
  limitTitle,
  notice,
  selected,
  uploadBar,
  ...props
}: UploadPickerProps & { notice?: string }) => {
  const { t } = useAppIntl();
  const noticeId = useId();
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const descriptionIds = [notice && noticeId, error && errorId]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex shrink-0 items-center gap-1">
          <label className="font-medium" id={labelId} htmlFor={id}>
            {label}{" "}
            <span className="text-destructive" aria-hidden="true">
              *
            </span>
            <span className="sr-only">{t("common.required")}</span>
          </label>
          <InfoPopover label={t("common.infoFor", { topic: label })}>
            <div className="grid gap-2">
              {help}
              {notice ? (
                <p id={noticeId} className="m-0 text-muted-foreground">
                  {notice}
                </p>
              ) : (
                <Skeleton className="h-5" />
              )}
            </div>
            <LimitNotes compact kinds={limitKinds} title={limitTitle} />
          </InfoPopover>
        </div>
        <p
          className="m-0 min-w-0 truncate text-right text-sm text-muted-foreground"
          title={selected}
        >
          {selected}
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <FilePicker
            {...props}
            aria-describedby={descriptionIds || undefined}
            aria-invalid={error ? true : undefined}
            aria-labelledby={labelId}
            aria-required="true"
            className={cn(
              "py-3 focus-within:ring-2 focus-within:ring-ring",
              !hasSelection && "md:grid md:min-h-36 md:place-items-center",
              className
            )}
            id={id}
          />
          {uploadBar}
        </div>
        {action}
      </div>
      {error && (
        <p className="m-0 text-sm font-medium text-destructive" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
};

const ConfiguredUploadPicker = (props: UploadPickerProps) => {
  const { directUploads } = useAppConfig();
  const { t } = useAppIntl();
  const notice = t(
    directUploads ? "upload.selectionStartsUpload" : "upload.submitStartsUpload"
  );

  return <UploadPickerContent {...props} notice={notice} />;
};

export const UploadPicker = (props: UploadPickerProps) => (
  <Suspense fallback={<UploadPickerContent {...props} disabled />}>
    <ConfiguredUploadPicker {...props} />
  </Suspense>
);
