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
import { useEffect, useId, useRef, useState } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { useSortableAccessibility } from "#components/ui/use-sortable-accessibility";
import { isBuildAsset } from "#lib/build";
import type { BuildEntry, BuildImageOptions } from "#lib/build";
import { getBuildImageQuality } from "#lib/build-quality";
import type { ImageQualityValues } from "#lib/build-quality";
import {
  getAutomaticViewport,
  getBuildPagePreviews,
  getBuildViewerSlots,
  getRotatedDimensions,
} from "#lib/build-viewport";
import type {
  BuildPageSettings,
  BuildViewport,
  Dimensions,
} from "#lib/build-viewport";
import { useAppConfig } from "#lib/hooks";
import type { AppIntl } from "#lib/i18n";
import type { PreviewImageDimensions } from "#lib/image";
import type { UploadQueue } from "#lib/uploads";

import { ComicViewerDialog } from "../comic-viewer/comic-viewer-dialog";
import {
  FileUploadBar,
  FileUploadError,
  useUploadProgress,
} from "../editor/upload-status";
import { Button } from "../ui/button";
import { ScrollRow } from "../ui/scroll-row";
import { BuildPageImage, getPageRasterSize } from "./build-page-preview";
import type { BuildImagePreviewLayout } from "./build-page-preview";
import { BuildPageSettingsDialog } from "./build-page-settings-dialog";
import {
  ImagePreviewCard,
  SortableImagePreviewCard,
} from "./image-preview-cards";
import type { BuildEntryPreview, ImagePreview } from "./image-preview-cards";
import { useBuildThumbnails } from "./use-build-thumbnails";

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

const getPreviewViewport = (
  t: AppIntl["t"],
  previews: BuildEntryPreview[],
  images: (PreviewImageDimensions | null | undefined)[],
  pages: ReturnType<typeof getBuildPagePreviews>,
  settings: BuildPageSettings,
  viewport: BuildViewport | null
) => {
  let status: string | undefined;
  const allPlanned = pages.every((input) => input !== null);
  const automatic = allPlanned
    ? getAutomaticViewport(pages, settings.cover, settings.coverIndex)
    : null;
  if (!allPlanned) {
    status = t(
      getPreviewIssue(images.filter((_, index) => previews[index].file))
    );
  }
  let uniform: Dimensions | null = null;
  if (viewport?.mode === "manual") {
    uniform = viewport.dimensions;
  } else if (viewport?.mode === "auto" && automatic) {
    uniform = automatic;
    status = t("build.viewport.dimensions", {
      width: uniform.width,
      height: uniform.height,
    });
  }
  const blankCanvas = uniform ?? automatic;
  return { automatic, blankCanvas, status, uniform };
};

interface SortableImagePreviewListProps {
  sensors: SensorDescriptor<SensorOptions>[];
  settings: BuildPageSettings;
  title: string;
  viewport: BuildViewport | null;
  qualityValues: ImageQualityValues;
  imagePreviews: ImagePreview[];
  entries: BuildEntry[];
  activeId: string | null;
  isSubmitting: boolean;
  uploads: UploadQueue | null;
  onDragStart: (event: DragStartEvent) => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragCancel: () => void;
  onRemoveImage: (id: string) => void;
  onReplaceImage: (id: string, file: File) => void;
  onImageOptions: (id: string, options: BuildImageOptions) => void;
  onInsertBlank: (id: string) => void;
}

export const SortableImagePreviewList = ({
  sensors,
  settings,
  title,
  viewport,
  qualityValues,
  imagePreviews,
  entries,
  activeId,
  isSubmitting,
  uploads,
  onDragStart,
  onDragEnd,
  onDragCancel,
  onRemoveImage,
  onReplaceImage,
  onImageOptions,
  onInsertBlank,
}: SortableImagePreviewListProps) => {
  // Named for hydration, as in AddableSortableTextFields.
  const dndContextId = useId();
  const t = useClientMessages();
  const [settingsId, setSettingsId] = useState<string | null>(null);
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
  const thumbnails = useBuildThumbnails(imagePreviews);
  const previewsById = new Map(
    imagePreviews.map((preview) => [preview.id, preview])
  );
  const previews = entries.map((entry): BuildEntryPreview => {
    if (!isBuildAsset(entry)) {
      return { ...entry, name: t("build.pageEdits.blank") };
    }
    return (
      previewsById.get(entry.id) ?? {
        ...entry,
        index: -1,
        lastModified: entry.file.lastModified,
        name: entry.file.name,
        url: "",
      }
    );
  });
  const accessibility = useSortableAccessibility(previews);
  const images = previews.map(({ file }) =>
    file ? thumbnails.get(file)?.dimensions : null
  );
  const pages = getBuildPagePreviews(
    previews.map(({ file, options }, index) => ({
      blank: !file,
      dimensions: images[index]?.original ?? null,
      options,
    })),
    settings
  );

  const { automatic, blankCanvas, status, uniform } = getPreviewViewport(
    t,
    previews,
    images,
    pages,
    settings,
    viewport
  );
  const layouts = previews.map(
    ({ file, options }, index): BuildImagePreviewLayout | undefined => {
      const inputPages = pages[index];
      if (!inputPages || (file ? !images[index] : !blankCanvas)) {
        return undefined;
      }
      return {
        normalizeRaster: !!viewport?.normalizeRaster,
        options,
        pages: inputPages.map((page) =>
          page.blank && blankCanvas
            ? {
                ...page,
                width: blankCanvas.width,
                height: blankCanvas.height,
              }
            : page
        ),
        quality,
        source: images[index] ?? undefined,
        sourceJPEG:
          !!file &&
          (file.type === "image/jpeg" || /\.jpe?g$/iu.test(file.name)),
        viewport: uniform,
      };
    }
  );
  const viewerReady = Boolean(automatic && viewport && quality);
  const direction = settings.direction === "ltr" ? "ltr" : "rtl";
  const viewerPages =
    viewerOpen && viewerReady
      ? layouts.flatMap((layout, index) => {
          const preview = previews[index];
          return (
            layout?.pages.map((page) => ({
              id: `${preview.id}:${page.offset}`,
              layout,
              page,
              placement: page.placement,
              title: preview.name,
              url: preview.file ? preview.url : undefined,
            })) ?? []
          );
        })
      : [];
  const activeIndex = previews.findIndex(({ id }) => id === activeId);
  const activePreview = previews[activeIndex];
  const settingsIndex = previews.findIndex(({ id }) => id === settingsId);
  const settingsPreview = previews[settingsIndex];
  const settingsDimensions = images[settingsIndex]?.original;
  const coverIndex = settings.cover ? (settings.coverIndex ?? 0) : -1;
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
          disabled={isSubmitting || !viewerReady}
          onClick={() => setViewerOpen(true)}
        >
          {t("common.openInComicViewer")}
        </Button>
      </div>
      <DndContext
        id={dndContextId}
        accessibility={accessibility}
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <SortableContext
          items={previews.map(({ id }) => id)}
          strategy={horizontalListSortingStrategy}
        >
          <ScrollRow>
            {previews.map((preview, index) => {
              const { file } = preview;
              const progress = file
                ? uploadProgress.files[preview.index]
                : undefined;
              const upload = progress?.file === file ? progress : undefined;
              return (
                <SortableImagePreviewCard
                  key={preview.id}
                  preview={preview}
                  layout={layouts[index]}
                  thumbnail={file ? thumbnails.get(file)?.urls : undefined}
                  disabled={isSubmitting}
                  isCover={index === coverIndex}
                  onInsertBlank={onInsertBlank}
                  onOpenSettings={setSettingsId}
                  onRemove={onRemoveImage}
                  uploadBar={upload && <FileUploadBar progress={upload} />}
                  uploadError={
                    upload?.status === "failed" && (
                      <FileUploadError
                        progress={upload}
                        disabled={isSubmitting}
                        onRetry={() => uploads?.retry(upload.id)}
                      />
                    )
                  }
                />
              );
            })}
          </ScrollRow>
        </SortableContext>
        <DragOverlay>
          {activePreview && (
            <ImagePreviewCard
              preview={activePreview}
              layout={layouts[activeIndex]}
              thumbnail={
                activePreview.file
                  ? thumbnails.get(activePreview.file)?.urls
                  : undefined
              }
            />
          )}
        </DragOverlay>
      </DndContext>
      {settingsPreview && (
        <BuildPageSettingsDialog
          key={settingsPreview.id}
          preview={settingsPreview}
          layout={layouts[settingsIndex]}
          thumbnail={
            settingsPreview.file
              ? thumbnails.get(settingsPreview.file)?.urls
              : undefined
          }
          disabled={isSubmitting}
          isCover={settingsIndex === coverIndex}
          canSplit={
            !settingsDimensions ||
            getRotatedDimensions(
              settingsDimensions,
              settingsPreview.options.rotation
            ).width >= 2
          }
          onClose={() => setSettingsId(null)}
          onReplace={onReplaceImage}
          onOptions={onImageOptions}
        />
      )}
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
              if (!page) {
                return null;
              }
              const dimensions =
                page.layout.viewport ??
                getPageRasterSize(page.layout, page.page);
              return (
                <BuildPageImage
                  caption={t("build.pageEdits.previewDetails", {
                    ...dimensions,
                    side: t(`build.spread.${page.placement}`),
                  })}
                  layout={page.layout}
                  name={page.title}
                  page={page.page}
                  url={page.url}
                />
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
