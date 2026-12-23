import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Bookmark,
  GripVertical,
  Settings,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { Badge } from "#components/ui/badge";
import { Button } from "#components/ui/button";
import type { BuildImageOptions } from "#lib/build";
import type { UploadSource } from "#lib/uploads";

import { BuildImageThumbnail, getPageRasterSize } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import { formatOutputPages } from "./use-build-page-plan";
import type { BuildOutputPages } from "./use-build-page-plan";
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
  range?: BuildOutputPages | null;
  /** One-based position among the images, without blank pages. */
  imageNumber: number;
  chapters?: readonly string[];
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
  disabled?: boolean;
  isCover: boolean;
  onOpenSettings: (id: string) => void;
  onRemove: (id: string) => void;
  uploadError?: ReactNode;
  uploadBar?: ReactNode;
}

/** The page under the pointer while it is dragged, as wide as its card. */
export const ImagePreviewCard = ({
  preview,
  layout,
  thumbnail,
}: {
  preview: BuildEntryPreview;
  layout?: BuildImagePreviewLayout;
  thumbnail?: BuildThumbnailURLs;
}) => (
  <div className="grid cursor-grabbing gap-1 rounded-control bg-card p-1.5 shadow-floating ring-2 ring-ring">
    <div className="flex h-32 items-center justify-center overflow-hidden rounded-control bg-muted">
      <BuildImageThumbnail
        layout={layout}
        name={preview.name}
        thumbnail={thumbnail}
      />
    </div>
    <p
      className="m-0 truncate text-xs text-muted-foreground"
      title={preview.name}
      dir="auto"
    >
      {preview.name}
    </p>
  </div>
);

/** Whether the page has settings of its own that take effect. */
const isCustomized = (
  { options }: BuildEntryPreview,
  layout: BuildImagePreviewLayout | undefined,
  isCover: boolean
) => {
  const { background, placement = "auto", rotation, split = "auto" } = options;
  if (background || rotation) {
    return true;
  }
  // The cover is never split or placed, and a split image is never placed.
  return (
    !isCover &&
    (split !== "auto" || (placement !== "auto" && layout?.pages.length !== 2))
  );
};

const PageReferences = ({
  id,
  range,
  chapters,
  preview,
  layout,
  isCover,
}: Pick<
  SortableImagePreviewCardProps,
  "id" | "range" | "chapters" | "preview" | "layout" | "isCover"
>) => {
  const t = useClientMessages();
  return (
    <div id={id} className="grid gap-1 text-xs">
      {range && (
        <p className="m-0 text-muted-foreground tabular-nums">
          {formatOutputPages(t, range)}
        </p>
      )}
      {isCover && (
        <Badge className="justify-self-start px-1.5">
          {t("build.viewport.cover")}
        </Badge>
      )}
      {isCustomized(preview, layout, isCover) && (
        <Badge className="min-w-0 justify-self-start px-1.5">
          <SlidersHorizontal
            aria-hidden="true"
            className="shrink-0"
            size={12}
          />
          <span className="truncate">{t("build.pageEdits.customized")}</span>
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

const iconButtonClass = "size-7 shrink-0 text-muted-foreground";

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
    opacity: isDragging ? 0.3 : 1,
    // Cards differ in height, and a scaled one would be distorted.
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <article
      ref={setNodeRef}
      id={id}
      aria-describedby={`${id}-position ${id}-references`}
      aria-label={preview.name}
      tabIndex={-1}
      style={style}
      className="flex min-w-0 scroll-m-4 flex-col gap-1 rounded-control border border-border bg-card p-1.5 focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="flex items-center gap-1">
        <button
          ref={setActivatorNodeRef}
          type="button"
          // Only the handle takes touches and pens from the scrolling page.
          className="inline-flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-muted-foreground transition-colors duration-state ease-state hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50"
          disabled={disabled}
          {...attributes}
          {...listeners}
          aria-label={t("sortableFields.reorder", { name: preview.name })}
        >
          <GripVertical aria-hidden="true" size={16} strokeWidth={2.25} />
        </button>
        <p
          id={`${id}-position`}
          className="m-0 min-w-0 flex-1 truncate text-xs font-medium tabular-nums"
        >
          {preview.file &&
            t("build.pageEdits.imagePosition", { index: imageNumber })}
        </p>
        <Button
          aria-label={
            preview.file
              ? t("build.removeImage", { name: preview.name })
              : t("build.pageEdits.removeBlank")
          }
          className={iconButtonClass}
          disabled={disabled}
          onClick={() => onRemove(preview.id)}
          size="icon"
          variant="ghost"
        >
          <X aria-hidden="true" size={14} strokeWidth={2.25} />
        </Button>
      </div>
      <div className="relative">
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- A larger target for a mouse. The handle has the semantics. */}
        <div
          className="flex h-32 cursor-grab items-center justify-center overflow-hidden rounded-control bg-muted active:cursor-grabbing"
          onPointerDown={(event) => {
            // Touches and pens scroll the page from here.
            if (event.pointerType === "mouse") {
              listeners?.onPointerDown(event);
            }
          }}
        >
          <BuildImageThumbnail
            layout={layout}
            name={preview.name}
            thumbnail={thumbnail}
          />
        </div>
        {disabled && (
          <div
            className="absolute inset-0 z-10 bg-background/50 backdrop-blur-xs"
            aria-hidden="true"
          />
        )}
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
          className={iconButtonClass}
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
        range={range}
        chapters={chapters}
        preview={preview}
        layout={layout}
        isCover={isCover}
      />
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
      {uploadError}
    </article>
  );
};
