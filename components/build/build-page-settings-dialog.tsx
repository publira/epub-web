import { cn } from "cn";
import { useEffect, useId, useRef } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { Button, buttonVariants } from "#components/ui/button";
import { Dialog, DialogContent } from "#components/ui/dialog";
import { SelectInput } from "#components/ui/select-input";
import { buildRotations } from "#lib/build";
import type {
  BuildImageOptions,
  BuildImageSplit,
  BuildRotation,
} from "#lib/build";

import { BuildImageThumbnail } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import type { BuildEntryPreview } from "./image-preview-cards";
import type { BuildThumbnailURLs } from "./use-build-thumbnails";

interface BuildPageSettingsDialogProps {
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
  disabled: boolean;
  isCover: boolean;
  canSplit: boolean;
  onClose: () => void;
  onReplace: (id: string, file: File) => void;
  onOptions: (id: string, options: BuildImageOptions) => void;
}

const PageBackgroundControl = ({
  preview,
  disabled,
  onOptions,
}: Pick<
  BuildPageSettingsDialogProps,
  "preview" | "disabled" | "onOptions"
>) => {
  const t = useClientMessages();
  const colorId = useId();
  const { background } = preview.options;
  return (
    <div className="grid content-start gap-1.5">
      <label className="font-medium" htmlFor={colorId}>
        {t("build.pageEdits.background")}
      </label>
      <div className="flex items-center gap-2">
        <input
          aria-label={t("build.pageEdits.backgroundFor", {
            name: preview.name,
          })}
          id={colorId}
          className="size-9 cursor-pointer rounded-control border border-input bg-card p-1 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
          disabled={disabled}
          onChange={(event) =>
            onOptions(preview.id, { background: event.currentTarget.value })
          }
          type="color"
          value={background ?? "#ffffff"}
        />
        {(preview.file || background) && (
          <Button
            disabled={disabled}
            onClick={() =>
              onOptions(preview.id, {
                background: background ? undefined : "#ffffff",
              })
            }
            size="sm"
            variant="outline"
          >
            {t(
              background
                ? "build.pageEdits.resetBackground"
                : "build.pageEdits.setBackground"
            )}
          </Button>
        )}
      </div>
    </div>
  );
};

export const BuildPageSettingsDialog = ({
  preview,
  layout,
  thumbnail,
  disabled,
  isCover,
  canSplit,
  onClose,
  onReplace,
  onOptions,
}: BuildPageSettingsDialogProps) => {
  const t = useClientMessages();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { id, file, name, options } = preview;
  const close = () => dialogRef.current?.close();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  return (
    <Dialog
      aria-describedby={`${titleId}-page`}
      aria-labelledby={titleId}
      className="w-[min(30rem,calc(100%-2rem))]"
      dialogRef={dialogRef}
      onClose={onClose}
    >
      <DialogContent className="grid gap-4 p-4 sm:p-6">
        <header className="flex items-center gap-3">
          <div className="flex size-30 shrink-0 items-center justify-center overflow-hidden rounded-control bg-muted">
            <BuildImageThumbnail
              layout={layout}
              name={name}
              thumbnail={thumbnail}
            />
          </div>
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 text-lg font-medium">
              {t("build.pageEdits.settings")}
            </h2>
            <p
              id={`${titleId}-page`}
              className="m-0 mt-1 text-sm wrap-anywhere text-muted-foreground"
              dir="auto"
            >
              {name}
            </p>
          </div>
        </header>
        <div className="grid gap-3 sm:grid-cols-2">
          {file && !isCover && (
            <label className="grid content-start gap-1.5 font-medium">
              {t("build.imageOptions.splitLabel")}
              <SelectInput
                aria-label={t("build.imageOptions.splitFor", { name })}
                disabled={disabled}
                onValueChange={(value) =>
                  onOptions(id, { split: value as BuildImageSplit })
                }
                value={options.split ?? "auto"}
              >
                <option value="auto">{t("build.imageOptions.auto")}</option>
                <option value="split" disabled={!canSplit}>
                  {t("build.imageOptions.split")}
                </option>
                <option value="keep">{t("build.imageOptions.keep")}</option>
              </SelectInput>
            </label>
          )}
          {file && (
            <label className="grid content-start gap-1.5 font-medium">
              {t("build.pageEdits.rotation")}
              <SelectInput
                aria-label={t("build.pageEdits.rotationFor", { name })}
                disabled={disabled}
                onValueChange={(value) =>
                  onOptions(id, { rotation: Number(value) as BuildRotation })
                }
                value={String(options.rotation ?? 0)}
              >
                {buildRotations.map((angle) => (
                  <option key={angle} value={angle}>
                    {t("build.pageEdits.angle", { angle })}
                  </option>
                ))}
              </SelectInput>
            </label>
          )}
          {!isCover && (
            <label className="grid content-start gap-1.5 font-medium">
              {t("build.imageOptions.placementLabel")}
              <SelectInput
                aria-label={t("build.imageOptions.placementFor", { name })}
                disabled={
                  disabled ||
                  options.split === "split" ||
                  layout?.pages.length === 2
                }
                onValueChange={(value) =>
                  onOptions(id, {
                    placement: value as BuildImageOptions["placement"],
                  })
                }
                value={options.placement ?? "auto"}
              >
                <option value="auto">
                  {t("build.imageOptions.autoPlacement")}
                </option>
                <option value="center">{t("build.spread.center")}</option>
                <option value="left">{t("build.spread.left")}</option>
                <option value="right">{t("build.spread.right")}</option>
              </SelectInput>
            </label>
          )}
          <PageBackgroundControl
            preview={preview}
            disabled={disabled}
            onOptions={onOptions}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          {file && (
            <label
              className={cn(
                buttonVariants({ variant: "outline" }),
                "focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50"
              )}
            >
              {t("build.imageOptions.replace")}
              <input
                accept="image/*"
                aria-label={t("build.imageOptions.replaceNamed", { name })}
                className="sr-only"
                disabled={disabled}
                onChange={(event) => {
                  const replacement = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (replacement) {
                    onReplace(id, replacement);
                  }
                }}
                type="file"
              />
            </label>
          )}
          <Button className="ml-auto" onClick={close}>
            {t("build.pageEdits.closeSettings")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};
