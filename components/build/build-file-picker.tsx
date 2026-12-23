"use client";

import { FolderOpen } from "lucide-react";
import { useId, useRef, useSyncExternalStore } from "react";
import type { Ref } from "react";

import { UploadPicker } from "#components/editor/upload-picker";
import { useClientMessages } from "#components/i18n/client-messages";
import { buildFileTypes, readDroppedSelection } from "#lib/build-file-import";
import type { BuildSelection } from "#lib/build-file-import";

import { Button } from "../ui/button";
import {
  useBuildFileImport,
  useBuildFileImportProgress,
} from "./use-build-file-import";

const subscribeToNothing = () => () => null;
const canSelectFolders = () => "webkitdirectory" in HTMLInputElement.prototype;
const canSelectFoldersOnServer = () => false;

interface BuildFolderPickerProps {
  disabled: boolean;
  onFilesChange: (files: File[]) => void;
}

/** A file input selects either files or folders, so folders have their own. */
const BuildFolderPicker = ({
  disabled,
  onFilesChange,
}: BuildFolderPickerProps) => {
  const t = useClientMessages("build.imagePicker");
  const input = useRef<HTMLInputElement>(null);
  const isSupported = useSyncExternalStore(
    subscribeToNothing,
    canSelectFolders,
    canSelectFoldersOnServer
  );
  if (!isSupported) {
    return null;
  }

  return (
    <>
      <input
        ref={input}
        hidden
        multiple
        type="file"
        webkitdirectory=""
        disabled={disabled}
        onChange={({ currentTarget }) => {
          const files = [...(currentTarget.files ?? [])];
          // Lets the same folder be selected again.
          currentTarget.value = "";
          onFilesChange(files);
        }}
      />
      <Button
        className="h-auto min-h-9"
        variant="outline"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <FolderOpen aria-hidden="true" size={14} />
        {t("folder")}
      </Button>
    </>
  );
};

/** Shows how far a running import is, with a way to stop it. */
const BuildFileImportStatus = () => {
  const t = useClientMessages("build.fileImport");
  const labelId = useId();
  const { cancelImport, isImporting } = useBuildFileImport();
  const [progress] = useBuildFileImportProgress();

  return (
    <>
      <output className="sr-only">{isImporting && t("listing")}</output>
      {isImporting && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <div className="grid min-w-0 flex-1 gap-1">
            <span id={labelId}>
              {progress ? t("progress", { ...progress }) : t("listing")}
            </span>
            <progress
              aria-labelledby={labelId}
              className="h-1.5 w-full appearance-none overflow-hidden rounded-full border-0 bg-muted forced-colors:appearance-auto [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
              max={progress?.total}
              value={progress?.completed}
            />
          </div>
          <Button size="sm" variant="outline" onClick={cancelImport}>
            {t("cancel")}
          </Button>
        </div>
      )}
    </>
  );
};

interface BuildFilePickerProps {
  disabled: boolean;
  error?: string;
  hasPages: boolean;
  id: string;
  imageCount: number;
  onSelect: (selection: BuildSelection) => void;
  ref: Ref<HTMLInputElement>;
}

/** Takes images, archives, and folders for the page list. */
export const BuildFilePicker = ({
  disabled,
  error,
  hasPages,
  id,
  imageCount,
  onSelect,
  ref,
}: BuildFilePickerProps) => {
  const t = useClientMessages("build");
  const { isImporting } = useBuildFileImport();
  const isBusy = disabled || isImporting;

  return (
    <div className="grid gap-2">
      <UploadPicker
        ref={ref}
        action={
          <BuildFolderPicker
            disabled={isBusy}
            onFilesChange={(files) => onSelect({ directories: [], files })}
          />
        }
        error={error}
        id={id}
        accept={buildFileTypes}
        multiple
        ctaText={t("imagePicker.cta")}
        label={t("images")}
        hasSelection={hasPages}
        help={
          <>
            <p className="m-0">{t("imagePicker.helper")}</p>
            <p className="m-0">{t("imagePicker.archives")}</p>
            {hasPages && <p className="m-0">{t("dragHint")}</p>}
          </>
        }
        limitKinds={[
          "requestSize",
          "pages",
          "assetSize",
          "imagePixels",
          "imageLongEdge",
          "timeout",
        ]}
        limitTitle={t("limits.title")}
        selected={t("selectedCount", { count: imageCount })}
        disabled={isBusy}
        onFilesChange={(files, transfer) =>
          onSelect(readDroppedSelection(files, transfer))
        }
      />
      <BuildFileImportStatus />
    </div>
  );
};
