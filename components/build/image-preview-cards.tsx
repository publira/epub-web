import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";
import type { ReactNode } from "react";

import type { BuildImageOptions, BuildImageSplit } from "#lib/build";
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

interface SortableImagePreviewCardProps {
  preview: ImagePreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
  disabled?: boolean;
  isCover: boolean;
  canSplit: boolean;
  onRemove: (id: string) => void;
  onReplace: (id: string, file: File) => void;
  onOptions: (id: string, options: BuildImageOptions) => void;
  uploadStatus?: ReactNode;
}

export const ImagePreviewCard = ({
  preview,
  layout,
  thumbnail,
}: {
  preview: ImagePreview;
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
      <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
        {formatLastModified(format, preview.lastModified)}
      </p>
    </div>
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
  uploadStatus,
}: SortableImagePreviewCardProps) => {
  const format = useFormatter();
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
          aria-label={t("removeImage", { name: preview.name })}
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
      <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
        {formatLastModified(format, preview.lastModified)}
      </p>
      <div className="mt-2 grid gap-1.5">
        {!isCover && (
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
        <label className="w-fit cursor-pointer rounded-control text-xs font-medium text-primary focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50">
          {t("imageOptions.replace")}
          <input
            accept="image/*"
            aria-label={t("imageOptions.replaceNamed", { name: preview.name })}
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
      </div>
      {uploadStatus}
    </div>
  );
};
