"use client";

import { Suspense, useId } from "react";
import type { ComponentProps } from "react";

import { FilePicker } from "#components/ui/file-picker";
import { Skeleton } from "#components/ui/skeleton";
import { useAppConfig, useAppIntl } from "#lib/hooks";

type UploadPickerProps = ComponentProps<typeof FilePicker>;

const ConfiguredUploadPicker = (props: UploadPickerProps) => {
  const { directUploads } = useAppConfig();
  const { t } = useAppIntl();
  const id = useId();

  return (
    <>
      <p id={id} className="m-0 text-sm font-normal text-muted-foreground">
        {t(
          directUploads
            ? "upload.selectionStartsUpload"
            : "upload.submitStartsUpload"
        )}
      </p>
      <FilePicker {...props} aria-describedby={id} />
    </>
  );
};

export const UploadPicker = (props: UploadPickerProps) => (
  <Suspense
    fallback={
      <>
        <Skeleton className="h-5 w-full" />
        <FilePicker {...props} disabled />
      </>
    }
  >
    <ConfiguredUploadPicker {...props} />
  </Suspense>
);
