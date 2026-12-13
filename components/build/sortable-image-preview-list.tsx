import { DndContext, DragOverlay, closestCenter } from "@dnd-kit/core";
import type {
  DragEndEvent,
  DragStartEvent,
  SensorDescriptor,
  SensorOptions,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";

import { getSafeImageConcurrency, mapConcurrent } from "#lib/async";
import type { BuildImageOptions } from "#lib/build";
import { getBuildImageQuality } from "#lib/build-quality";
import type { ImageQualityValues } from "#lib/build-quality";
import {
  getAutomaticViewport,
  getBuildPagePreviews,
  getBuildViewerSlots,
} from "#lib/build-viewport";
import type {
  BuildPageSettings,
  BuildViewport,
  Dimensions,
} from "#lib/build-viewport";
import { useAppConfig } from "#lib/hooks";
import { getPreviewImageDimensions } from "#lib/image";
import type { PreviewImageDimensions } from "#lib/image";
import type { UploadQueue, UploadSource } from "#lib/uploads";

import { ComicViewerDialog } from "../comic-viewer/comic-viewer-dialog";
import { FileUploadStatus, useUploadProgress } from "../editor/upload-status";
import { Button } from "../ui/button";
import { ScrollRow } from "../ui/scroll-row";
import { BuildPageImage } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import {
  ImagePreviewCard,
  SortableImagePreviewCard,
} from "./image-preview-cards";
import type { ImagePreview } from "./image-preview-cards";

const getPreviewIssue = (
  images: (PreviewImageDimensions | null | undefined)[]
) => {
  if (images.includes(undefined)) {
    return "build.viewport.pending";
  }
  if (images.includes(null)) {
    return "build.viewport.unreadable";
  }
  return "build.imageOptions.tooNarrow";
};

interface SortableImagePreviewListProps {
  sensors: SensorDescriptor<SensorOptions>[];
  settings: BuildPageSettings;
  title: string;
  viewport: BuildViewport | null;
  qualityValues: ImageQualityValues;
  imagePreviews: ImagePreview[];
  activePreview: ImagePreview | null;
  isSubmitting: boolean;
  uploads: UploadQueue | null;
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onRemoveImage: (id: string) => void;
  onReplaceImage: (id: string, file: File) => void;
  onImageOptions: (id: string, options: BuildImageOptions) => void;
}

export const SortableImagePreviewList = ({
  sensors,
  settings,
  title,
  viewport,
  qualityValues,
  imagePreviews,
  activePreview,
  isSubmitting,
  uploads,
  onDragStart,
  onDragEnd,
  onRemoveImage,
  onReplaceImage,
  onImageOptions,
}: SortableImagePreviewListProps) => {
  // Named for hydration, as in AddableSortableTextFields.
  const dndContextId = useId();
  const t = useTranslations();
  const [viewerOpen, setViewerOpen] = useState(false);
  const viewerDialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = viewerDialogRef.current;
    if (viewerOpen && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [viewerOpen]);
  const limits = useAppConfig();
  const quality = getBuildImageQuality(qualityValues, limits);
  const uploadProgress = useUploadProgress(uploads);
  const dimensionCache = useRef(
    new WeakMap<UploadSource, Promise<PreviewImageDimensions>>()
  );
  const [dimensions, setDimensions] = useState(
    new Map<UploadSource, PreviewImageDimensions | null>()
  );

  useEffect(() => {
    let cancelled = false;
    const cache = dimensionCache.current;
    const readDimensions = async () => {
      const entries = await mapConcurrent(
        imagePreviews,
        getSafeImageConcurrency(),
        async ({ file, url }) => {
          if (cancelled) {
            return [file, null] as const;
          }
          let measurement = cache.get(file);
          if (!measurement) {
            measurement = getPreviewImageDimensions(url);
            cache.set(file, measurement);
          }
          try {
            return [file, await measurement] as const;
          } catch {
            cache.delete(file);
            return [file, null] as const;
          }
        }
      );
      if (!cancelled) {
        setDimensions(new Map(entries));
      }
    };
    void readDimensions();
    return () => {
      cancelled = true;
    };
  }, [imagePreviews]);

  const images = imagePreviews.map(({ file }) => dimensions.get(file));
  const pages = getBuildPagePreviews(
    imagePreviews.map(({ options }, index) => ({
      dimensions: images[index]?.original ?? null,
      options,
    })),
    settings
  );

  let uniform: Dimensions | null = null;
  let status: string | undefined;
  const allPlanned = pages.every((input) => input !== null);
  if (!allPlanned) {
    status = t(getPreviewIssue(images));
  }
  if (viewport?.mode === "manual") {
    uniform = viewport.dimensions;
  } else if (viewport?.mode === "auto" && allPlanned) {
    uniform = getAutomaticViewport(pages, settings.cover, settings.coverIndex);
    if (uniform) {
      status = t("build.viewport.dimensions", {
        width: uniform.width,
        height: uniform.height,
      });
    }
  }

  const layouts = images.map(
    (image, index): BuildImagePreviewLayout | undefined => {
      const inputPages = pages[index];
      if (!image || !inputPages) {
        return undefined;
      }
      const { file } = imagePreviews[index];
      return {
        normalizeRaster: !!viewport?.normalizeRaster,
        pages: inputPages,
        quality,
        source: image,
        sourceJPEG: file.type === "image/jpeg" || /\.jpe?g$/iu.test(file.name),
        viewport: uniform,
      };
    }
  );
  const viewerReady = allPlanned && Boolean(viewport && quality);
  const direction = settings.direction === "ltr" ? "ltr" : "rtl";
  const viewerPages =
    viewerOpen && viewerReady
      ? layouts.flatMap(
          (layout, index) =>
            layout?.pages.map((page) => ({
              id: `${imagePreviews[index].id}:${page.offset}`,
              layout,
              page,
              placement: page.placement,
              title: imagePreviews[index].name,
              url: imagePreviews[index].url,
            })) ?? []
        )
      : [];
  const viewerSlots = getBuildViewerSlots(viewerPages, direction);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {status && (
          <output className="m-0 text-sm text-muted-foreground">
            {status}
          </output>
        )}
        {quality && quality.preset !== "original" && (
          <p className="m-0 text-xs text-muted-foreground">
            {t("build.imageQuality.previewHelp")}
          </p>
        )}
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          disabled={isSubmitting || !viewerReady}
          onClick={() => setViewerOpen(true)}
        >
          {t("common.openInComicViewer")}
        </Button>
      </div>
      <DndContext
        id={dndContextId}
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <SortableContext
          items={imagePreviews.map(({ id }) => id)}
          strategy={horizontalListSortingStrategy}
        >
          <ScrollRow>
            {imagePreviews.map((preview) => {
              const progress = uploadProgress.files[preview.index];
              return (
                <SortableImagePreviewCard
                  key={preview.id}
                  preview={preview}
                  layout={layouts[preview.index]}
                  disabled={isSubmitting}
                  isCover={
                    settings.cover &&
                    preview.index === (settings.coverIndex ?? 0)
                  }
                  canSplit={images[preview.index]?.original.width !== 1}
                  onRemove={onRemoveImage}
                  onReplace={onReplaceImage}
                  onOptions={onImageOptions}
                  uploadStatus={
                    progress?.file === preview.file && (
                      <FileUploadStatus
                        progress={progress}
                        disabled={isSubmitting}
                        onRetry={() => uploads?.retry(progress.id)}
                      />
                    )
                  }
                />
              );
            })}
          </ScrollRow>
        </SortableContext>
        <DragOverlay>
          {activePreview !== null && (
            <ImagePreviewCard
              preview={activePreview}
              layout={layouts[activePreview.index]}
            />
          )}
        </DragOverlay>
      </DndContext>
      {viewerSlots.length > 0 && (
        <ComicViewerDialog
          dialogRef={viewerDialogRef}
          onClose={() => setViewerOpen(false)}
          pages={viewerSlots.map(({ page }, index) => ({
            id: page?.id ?? `blank:${index}`,
            layout: page?.placement === "center" ? "spread" : "single",
            src: page?.url ?? "",
            title: page?.title ?? "",
          }))}
          preview={{
            count: viewerPages.length,
            numberAt: (index) => viewerSlots[index].number,
            renderPage: (index) => {
              const { page } = viewerSlots[index];
              return (
                page && (
                  <BuildPageImage
                    layout={page.layout}
                    name={page.title}
                    page={page.page}
                    url={page.url}
                  />
                )
              );
            },
          }}
          readingDirection={direction}
          spreadStartIndex={0}
          title={title}
        />
      )}
    </>
  );
};
