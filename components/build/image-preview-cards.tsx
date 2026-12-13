import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import type { ReactNode } from "react";

import { buildRotations } from "#lib/build";
import type {
  BuildImageOptions,
  BuildImageSplit,
  BuildRotation,
} from "#lib/build";
import { formatLastModified } from "#lib/format";
import type { UploadSource } from "#lib/uploads";

import { SelectInput } from "../ui/select-input";
import { BuildImageThumbnail, getPageRasterSize } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import type { BuildThumbnailURLs } from "./use-build-thumbnails";

export interface ImagePreview {
  file: UploadSource;
  id: string;
  index: number;
  lastModified: number;
  name: string;
  options: BuildImageOptions;
  url: string;
}

export type BuildEntryPreview =
  | ImagePreview
  | { id: string; name: string; options: BuildImageOptions; file?: undefined };

interface SortableImagePreviewCardProps {
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
  disabled?: boolean;
  isCover: boolean;
  canSplit: boolean;
  onRemove: (id: string) => void;
  onReplace: (id: string, file: File) => void;
  onOptions: (id: string, options: BuildImageOptions) => void;
  onInsertBlank: (id: string) => void;
  uploadStatus?: ReactNode;
}

export const ImagePreviewCard = ({
  preview,
  layout,
  thumbnail,
}: {
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
}) => {
  const format = useFormatter();

  return (
    <div className="w-32 shrink-0">
      <div className="mb-2 flex aspect-square cursor-grabbing items-center justify-center overflow-hidden rounded-control bg-muted shadow-floating ring-2 ring-ring">
        <BuildImageThumbnail
          layout={layout}
          name={preview.name}
          thumbnail={thumbnail}
        />
      </div>
      <p
        className="truncate text-xs text-muted-foreground"
        title={preview.name}
      >
        {preview.name}
      </p>
      {preview.file && (
        <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
          {formatLastModified(format, preview.lastModified)}
        </p>
      )}
    </div>
  );
};

const PageBackgroundControl = ({
  preview,
  disabled,
  onOptions,
}: Pick<
  SortableImagePreviewCardProps,
  "preview" | "disabled" | "onOptions"
>) => {
  const t = useTranslations("build");
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <label className="flex items-center gap-1 text-xs font-medium">
        <input
          aria-label={t("pageEdits.backgroundFor", { name: preview.name })}
          className="h-6 w-7 cursor-pointer rounded-control disabled:cursor-not-allowed"
          disabled={disabled}
          onChange={(event) =>
            onOptions(preview.id, { background: event.currentTarget.value })
          }
          type="color"
          value={preview.options.background ?? "#ffffff"}
        />
        {t("pageEdits.background")}
      </label>
      {(preview.file || preview.options.background) && (
        <button
          className="cursor-pointer text-xs font-medium text-primary disabled:opacity-50"
          disabled={disabled}
          onClick={() =>
            onOptions(preview.id, {
              background: preview.options.background ? undefined : "#ffffff",
            })
          }
          type="button"
        >
          {t(
            preview.options.background
              ? "pageEdits.resetBackground"
              : "pageEdits.setBackground"
          )}
        </button>
      )}
    </div>
  );
};

const PageDetails = ({
  preview,
  layout,
  isCover,
}: Pick<SortableImagePreviewCardProps, "preview" | "layout" | "isCover">) => {
  const format = useFormatter();
  const t = useTranslations("build");
  return (
    <>
      {layout?.quality && layout.quality.preset !== "original" && (
        <p className="m-0 text-xs text-muted-foreground">
          {layout.pages
            .map((page) =>
              t("imageQuality.rasterSize", {
                ...getPageRasterSize(layout, page),
              })
            )
            .join(" · ")}
        </p>
      )}
      {isCover && (
        <p className="m-0 text-xs text-muted-foreground">
          {t("viewport.cover")}
        </p>
      )}
      {preview.file && (
        <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
          {formatLastModified(format, preview.lastModified)}
        </p>
      )}
    </>
  );
};

export const SortableImagePreviewCard = ({
  preview,
  layout,
  thumbnail,
  disabled,
  isCover,
  canSplit,
  onRemove,
  onReplace,
  onOptions,
  onInsertBlank,
  uploadStatus,
}: SortableImagePreviewCardProps) => {
  const t = useTranslations("build");
  const id = useId();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ disabled, id: preview.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="group w-32 shrink-0 snap-start"
    >
      <div
        className="relative mb-2 flex aspect-square cursor-grab items-center justify-center overflow-hidden rounded-control bg-muted active:cursor-grabbing"
        style={{ opacity: isDragging ? 0.3 : 1 }}
        {...attributes}
        {...listeners}
      >
        <BuildImageThumbnail
          layout={layout}
          name={preview.name}
          thumbnail={thumbnail}
        />
        {disabled && (
          <div
            className="pointer-events-auto absolute inset-0 z-10 bg-background/50 backdrop-blur-xs"
            aria-hidden="true"
          />
        )}
        <button
          type="button"
          className="absolute top-1.5 right-1.5 inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-control border border-border bg-card/90 text-foreground transition-colors duration-state ease-state hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          disabled={disabled}
          onClick={() => onRemove(preview.id)}
          aria-label={
            preview.file
              ? t("removeImage", { name: preview.name })
              : t("pageEdits.removeBlank")
          }
        >
          <X aria-hidden="true" size={14} strokeWidth={2.25} />
        </button>
      </div>
      <p
        className="truncate text-xs text-muted-foreground"
        title={preview.name}
      >
        {preview.name}
      </p>
      <PageDetails preview={preview} layout={layout} isCover={isCover} />
      <div className="mt-2 grid gap-1.5">
        {preview.file && !isCover && (
          <>
            <label className="text-xs font-medium" htmlFor={`${id}-split`}>
              {t("imageOptions.splitLabel")}
            </label>
            <SelectInput
              aria-label={t("imageOptions.splitFor", { name: preview.name })}
              className="h-8 px-1 py-0 text-xs"
              disabled={disabled}
              id={`${id}-split`}
              onValueChange={(value) =>
                onOptions(preview.id, { split: value as BuildImageSplit })
              }
              value={preview.options.split ?? "auto"}
            >
              <option value="auto">{t("imageOptions.auto")}</option>
              <option value="split" disabled={!canSplit}>
                {t("imageOptions.split")}
              </option>
              <option value="keep">{t("imageOptions.keep")}</option>
            </SelectInput>
          </>
        )}
        {preview.file && (
          <label className="grid gap-1 text-xs font-medium">
            {t("pageEdits.rotation")}
            <SelectInput
              aria-label={t("pageEdits.rotationFor", { name: preview.name })}
              className="h-8 px-1 py-0 text-xs"
              disabled={disabled}
              onValueChange={(value) =>
                onOptions(preview.id, {
                  rotation: Number(value) as BuildRotation,
                })
              }
              value={String(preview.options.rotation ?? 0)}
            >
              {buildRotations.map((angle) => (
                <option key={angle} value={angle}>
                  {t("pageEdits.angle", { angle })}
                </option>
              ))}
            </SelectInput>
          </label>
        )}
        {!isCover && (
          <>
            <label className="text-xs font-medium" htmlFor={`${id}-placement`}>
              {t("imageOptions.placementLabel")}
            </label>
            <SelectInput
              aria-label={t("imageOptions.placementFor", {
                name: preview.name,
              })}
              className="h-8 px-1 py-0 text-xs"
              disabled={
                disabled ||
                preview.options.split === "split" ||
                layout?.pages.length === 2
              }
              id={`${id}-placement`}
              onValueChange={(value) =>
                onOptions(preview.id, {
                  placement: value as BuildImageOptions["placement"],
                })
              }
              value={preview.options.placement ?? "auto"}
            >
              <option value="auto">{t("imageOptions.autoPlacement")}</option>
              <option value="center">{t("spread.center")}</option>
              <option value="left">{t("spread.left")}</option>
              <option value="right">{t("spread.right")}</option>
            </SelectInput>
          </>
        )}
        <PageBackgroundControl
          preview={preview}
          disabled={disabled}
          onOptions={onOptions}
        />
        {preview.file && (
          <label className="w-fit cursor-pointer rounded-control text-xs font-medium text-primary focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50">
            {t("imageOptions.replace")}
            <input
              accept="image/*"
              aria-label={t("imageOptions.replaceNamed", {
                name: preview.name,
              })}
              className="sr-only"
              disabled={disabled}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) {
                  onReplace(preview.id, file);
                }
              }}
              type="file"
            />
          </label>
        )}
        <button
          aria-label={t("pageEdits.insertAfter", { name: preview.name })}
          className="w-fit cursor-pointer text-xs font-medium text-primary disabled:opacity-50"
          disabled={disabled}
          onClick={() => onInsertBlank(preview.id)}
          type="button"
        >
          {t("pageEdits.insertBlank")}
        </button>
      </div>
      {uploadStatus}
    </div>
  );
};
