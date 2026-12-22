import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Bookmark, Plus, Settings, X } from "lucide-react";
import type { ReactNode } from "react";

import {
  useClientLocale,
  useClientMessages,
} from "#components/i18n/client-messages";
import { Badge } from "#components/ui/badge";
import { Button } from "#components/ui/button";
import type { BuildImageOptions } from "#lib/build";
import type { BuildPageRange } from "#lib/build-viewport";
import { formatLastModified } from "#lib/format";
import type { UploadSource } from "#lib/uploads";

import { BuildImageThumbnail, getPageRasterSize } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import { formatEpubPages } from "./use-build-page-plan";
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
  /** Element ID other controls use to bring the card into view. */
  id: string;
  range?: BuildPageRange | null;
  /** One-based position among the images, without blank pages. */
  imageNumber: number;
  chapters?: readonly string[];
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
  disabled?: boolean;
  isCover: boolean;
  onInsertBlank: (id: string) => void;
  onOpenSettings: (id: string) => void;
  onRemove: (id: string) => void;
  uploadError?: ReactNode;
  uploadBar?: ReactNode;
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
  const locale = useClientLocale();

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
          {formatLastModified(locale, preview.lastModified)}
        </p>
      )}
    </div>
  );
};

const PageDetails = ({
  preview,
  layout,
}: Pick<SortableImagePreviewCardProps, "preview" | "layout">) => {
  const t = useClientMessages();
  return (
    <>
      {layout?.quality && layout.quality.preset !== "original" && (
        <p className="m-0 text-xs text-muted-foreground">
          {layout.pages
            .map((page) =>
              t("build.imageQuality.rasterSize", {
                ...getPageRasterSize(layout, page),
              })
            )
            .join(" · ")}
        </p>
      )}
      {preview.file && (
        <p className="m-0 mt-1 text-[11px] text-muted-foreground/70">
          {formatLastModified(t.locale, preview.lastModified)}
        </p>
      )}
    </>
  );
};

const PageReferences = ({
  id,
  preview,
  range,
  imageNumber,
  chapters,
  isCover,
}: Pick<
  SortableImagePreviewCardProps,
  "id" | "preview" | "range" | "imageNumber" | "chapters" | "isCover"
>) => {
  const t = useClientMessages();
  return (
    <div id={id} className="mb-1 grid gap-1 text-xs">
      <p className="m-0 tabular-nums">
        {preview.file && (
          <span className="block">
            {t("build.pageEdits.imagePosition", { index: imageNumber })}
          </span>
        )}
        {range && (
          <span className="block text-muted-foreground">
            {formatEpubPages(t, range)}
          </span>
        )}
      </p>
      {isCover && (
        <Badge className="justify-self-start px-1.5">
          {t("build.viewport.cover")}
        </Badge>
      )}
      {chapters?.map((title, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- chapters may share a title
        <Badge key={index} className="min-w-0 justify-self-start px-1.5">
          <Bookmark aria-hidden="true" className="shrink-0" size={12} />
          <span className="truncate" title={title}>
            {t("build.pageEdits.chapterStart", { title })}
          </span>
        </Badge>
      ))}
    </div>
  );
};

export const SortableImagePreviewCard = ({
  id,
  range,
  imageNumber,
  chapters,
  preview,
  layout,
  thumbnail,
  disabled,
  isCover,
  onInsertBlank,
  onOpenSettings,
  onRemove,
  uploadError,
  uploadBar,
}: SortableImagePreviewCardProps) => {
  const t = useClientMessages();
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    attributes: { roleDescription: t("drag.draggable") },
    disabled,
    id: preview.id,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <article
      ref={setNodeRef}
      id={id}
      aria-describedby={`${id}-references`}
      aria-label={preview.name}
      tabIndex={-1}
      style={style}
      className="w-32 shrink-0 snap-start scroll-m-4 rounded-control focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="relative mb-1">
        <div
          ref={setActivatorNodeRef}
          className="relative flex aspect-square cursor-grab items-center justify-center overflow-hidden rounded-control bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
          style={{ opacity: isDragging ? 0.3 : 1 }}
          {...attributes}
          {...listeners}
          aria-label={t("sortableFields.reorder", { name: preview.name })}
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
        </div>
        <button
          type="button"
          className="absolute top-1.5 right-1.5 inline-flex size-7 cursor-pointer touch-none items-center justify-center rounded-control border border-border bg-card/90 text-foreground transition-colors duration-state ease-state hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          disabled={disabled}
          onClick={() => onRemove(preview.id)}
          aria-label={
            preview.file
              ? t("build.removeImage", { name: preview.name })
              : t("build.pageEdits.removeBlank")
          }
        >
          <X aria-hidden="true" size={14} strokeWidth={2.25} />
        </button>
        {uploadBar}
      </div>
      <div className="flex items-center justify-between gap-1">
        <p
          className="m-0 min-w-0 truncate text-xs text-muted-foreground"
          title={preview.name}
          dir="auto"
        >
          {preview.name}
        </p>
        <Button
          aria-haspopup="dialog"
          aria-label={t("build.pageEdits.settingsFor", { name: preview.name })}
          id={`${id}-settings`}
          className="size-8 shrink-0 text-muted-foreground"
          disabled={disabled}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onOpenSettings(preview.id);
          }}
          size="icon"
          title={t("build.pageEdits.settings")}
          variant="ghost"
        >
          <Settings aria-hidden="true" size={16} />
        </Button>
      </div>
      <PageReferences
        id={`${id}-references`}
        preview={preview}
        range={range}
        imageNumber={imageNumber}
        chapters={chapters}
        isCover={isCover}
      />
      <Button
        aria-label={t("build.pageEdits.insertAfter", { name: preview.name })}
        className="h-7 w-full justify-start gap-1 px-1 text-xs text-muted-foreground"
        disabled={disabled}
        onClick={() => onInsertBlank(preview.id)}
        size="sm"
        variant="ghost"
      >
        <Plus aria-hidden="true" size={14} />
        {t("build.pageEdits.insertBlank")}
      </Button>
      <PageDetails preview={preview} layout={layout} />
      {uploadError}
    </article>
  );
};
