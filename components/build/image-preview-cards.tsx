import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { MouseEventHandler, ReactNode } from "react";

import { formatLastModified } from "#lib/format";
import type { UploadSource } from "#lib/uploads";

import { BuildImageThumbnail } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";

export interface ImagePreview {
  file: UploadSource;
  id: string;
  mimeType: string;
  index: number;
  lastModified: number;
  name: string;
  url: string;
}

interface SortableImagePreviewCardProps {
  preview: ImagePreview;
  layout?: BuildImagePreviewLayout;
  disabled?: boolean;
  onRemove: MouseEventHandler<HTMLButtonElement>;
  uploadStatus?: ReactNode;
}

export const ImagePreviewCard = ({
  preview,
  layout,
}: {
  preview: ImagePreview;
  layout?: BuildImagePreviewLayout;
}) => {
  const format = useFormatter();

  return (
    <div className="w-32 shrink-0">
      <div className="mb-2 flex aspect-square cursor-grabbing items-center justify-center overflow-hidden rounded-control bg-muted shadow-floating ring-2 ring-ring">
        <BuildImageThumbnail
          layout={layout}
          name={preview.name}
          url={preview.url}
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
  disabled,
  onRemove,
  uploadStatus,
}: SortableImagePreviewCardProps) => {
  const format = useFormatter();
  const t = useTranslations();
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
          url={preview.url}
        />
        {disabled && (
          <div
            className="pointer-events-auto absolute inset-0 z-10 bg-background/50 backdrop-blur-xs"
            aria-hidden="true"
          />
        )}
        <button
          type="button"
          data-index={preview.index}
          className="absolute top-1.5 right-1.5 inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-control border border-border bg-card/90 text-foreground transition-colors duration-state ease-state hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          disabled={disabled}
          onClick={onRemove}
          aria-label={t("build.removeImage", { name: preview.name })}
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
      {layout?.cover && (
        <p className="m-0 text-xs text-muted-foreground">
          {t("build.viewport.cover")}
        </p>
      )}
      <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
        {formatLastModified(format, preview.lastModified)}
      </p>
      {uploadStatus}
    </div>
  );
};
