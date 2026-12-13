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
import {
  getAutomaticViewport,
  getBuildPagePreviews,
} from "#lib/build-viewport";
import type { BuildViewport, Dimensions } from "#lib/build-viewport";
import { useAppConfig } from "#lib/hooks";
import {
  getPreviewImageDimensions,
  getResizedImageDimensions,
} from "#lib/image";
import type { PreviewImageDimensions } from "#lib/image";
import type { UploadQueue, UploadSource } from "#lib/uploads";

import { FileUploadStatus, useUploadProgress } from "../editor/upload-status";
import { ScrollRow } from "../ui/scroll-row";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import {
  ImagePreviewCard,
  SortableImagePreviewCard,
} from "./image-preview-cards";
import type { ImagePreview } from "./image-preview-cards";

interface SortableImagePreviewListProps {
  sensors: SensorDescriptor<SensorOptions>[];
  cover: boolean;
  direction: string;
  viewport: BuildViewport | null;
  imagePreviews: ImagePreview[];
  activePreview: ImagePreview | null;
  isSubmitting: boolean;
  uploads: UploadQueue | null;
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onRemoveImage: React.MouseEventHandler<HTMLButtonElement>;
}

export const SortableImagePreviewList = ({
  sensors,
  cover,
  direction,
  viewport,
  imagePreviews,
  activePreview,
  isSubmitting,
  uploads,
  onDragStart,
  onDragEnd,
  onRemoveImage,
}: SortableImagePreviewListProps) => {
  // Named for hydration, as in AddableSortableTextFields.
  const dndContextId = useId();
  const t = useTranslations("build.viewport");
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

  const images = imagePreviews.map(({ file }, index) => {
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
    const source = compressed ? resized : original;
    const isCover = cover && index === 0;
    const pages = getBuildPagePreviews(source, isCover, direction);
    return {
      cover: isCover,
      pages,
      rasterSource: source,
      // The existing resize preserves the display orientation. An original
      // spread is split in raster order, before any EXIF rotation.
      oriented: compressed || pages.length === 1,
      source: pages.length === 1 && !compressed ? oriented : source,
    };
  });

  let uniform: Dimensions | null = null;
  let status: string | undefined;
  if (viewport?.mode === "manual") {
    uniform = viewport.dimensions;
  } else if (viewport?.mode === "auto") {
    if (images.every((input) => input !== null)) {
      uniform = getAutomaticViewport(
        images.map(({ pages }) => pages),
        cover
      );
      if (uniform) {
        status = t("dimensions", {
          width: uniform.width,
          height: uniform.height,
        });
      }
    } else {
      status = imagePreviews.some(({ file }) => !dimensions.has(file))
        ? t("pending")
        : t("unreadable");
    }
  }

  const layouts = images.map((image): BuildImagePreviewLayout | undefined =>
    image
      ? {
          ...image,
          normalizeRaster: !!viewport?.normalizeRaster,
          viewport: uniform,
        }
      : undefined
  );

  return (
    <>
      {status && (
        <output className="m-0 text-sm text-muted-foreground">{status}</output>
      )}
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
                  onRemove={onRemoveImage}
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
    </>
  );
};
