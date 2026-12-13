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
import {
  getPreviewImageDimensions,
  getResizedImageDimensions,
} from "#lib/image";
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

interface SortableImagePreviewListProps {
  sensors: SensorDescriptor<SensorOptions>[];
  settings: BuildPageSettings;
  title: string;
  viewport: BuildViewport | null;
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
  const { maxImageLongEdge } = useAppConfig();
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

  const images = imagePreviews.map(({ file }) => {
    const measured = dimensions.get(file);
    if (!measured) {
      return null;
    }
    const { original, oriented } = measured;
    const resized = getResizedImageDimensions(
      oriented,
      !("project" in file) && file.type.startsWith("image/")
        ? maxImageLongEdge
        : 0
    );
    const compressed =
      resized.width !== oriented.width || resized.height !== oriented.height;
    return {
      oriented,
      raster: compressed ? resized : original,
      resized: compressed,
    };
  });
  const pages = getBuildPagePreviews(
    imagePreviews.map(({ options }, index) => ({
      dimensions: images[index]?.raster ?? null,
      options,
    })),
    settings
  );

  let uniform: Dimensions | null = null;
  let status: string | undefined;
  const allPlanned = pages.every((input) => input !== null);
  if (!allPlanned) {
    if (imagePreviews.some(({ file }) => !dimensions.has(file))) {
      status = t("build.viewport.pending");
    } else if (images.some((image) => !image)) {
      status = t("build.viewport.unreadable");
    } else {
      status = t("build.imageOptions.tooNarrow");
    }
  }
  if (viewport?.mode === "manual") {
    uniform = viewport.dimensions;
  } else if (viewport?.mode === "auto" && allPlanned) {
    uniform = getAutomaticViewport(pages, settings.cover);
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
      return {
        normalizeRaster: !!viewport?.normalizeRaster,
        pages: inputPages,
        rasterSource: image.raster,
        resized: image.resized,
        source:
          inputPages.length === 1 && !image.resized
            ? image.oriented
            : image.raster,
        viewport: uniform,
      };
    }
  );
  const direction = settings.direction === "ltr" ? "ltr" : "rtl";
  const viewerPages =
    viewerOpen && allPlanned && viewport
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
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          disabled={isSubmitting || !allPlanned || !viewport}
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
                  isCover={settings.cover && preview.index === 0}
                  canSplit={images[preview.index]?.raster.width !== 1}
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
