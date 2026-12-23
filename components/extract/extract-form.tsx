"use client";

import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useEffect, useEffectEvent, useId, useRef } from "react";

import {
  ConversionControls,
  ConversionSubmit,
} from "#components/editor/conversion-controls";
import {
  ConversionFeedback,
  useConversionFeedback,
} from "#components/editor/conversion-feedback";
import { UploadPicker } from "#components/editor/upload-picker";
import {
  DiscardUploads,
  FileUploadBar,
  UploadFeedback,
  useUploadProgress,
} from "#components/editor/upload-status";
import { useConversionInput } from "#components/editor/use-conversion-input";
import {
  createBuildAsset,
  isBuildAsset,
  validateBuildEntries,
} from "#lib/build";
import { importChapterMarkers } from "#lib/build-chapters";
import type { BuildImport } from "#lib/build-draft";
import { getEmptyBuildValues } from "#lib/build-draft";
import { createCBZ } from "#lib/cbz";
import { formatSizeLabel } from "#lib/format";
import { useAppConfigPromise, useAppIntl, useDrop } from "#lib/hooks";
import { localized } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import type { Inspection } from "#lib/inspection";
import type {
  ExtractedImage,
  ExtractResult,
  ImageArchiveFormat,
} from "#lib/mutations";
import {
  ApiError,
  downloadExtractedSelection,
  extractedAssetURL,
  extractMutationFn,
  inspectMutationFn,
} from "#lib/mutations";
import type { UploadSource } from "#lib/uploads";
import { triggerDownload, triggerURLDownload } from "#lib/utils";
import { zipAsync } from "#lib/zip";

import {
  useDraftState,
  useFormDraft,
  useSelectionOrder,
  whileRunning,
} from "../editor/editor-state";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropOverlay } from "../ui/drop-overlay";
import { ExtractedImagesGallery } from "./extracted-images-gallery";
import { InspectionReport } from "./inspection-report";

/** The stored ZIP may be gone, and a CBZ is made from the images themselves. */
const canDownloadAll = (result: ExtractResult, format: ImageArchiveFormat) =>
  format === "cbz"
    ? result.images.length > 0
    : !("project" in result) || !!result.archive;

const downloadLocalImages = async (
  images: ExtractedImage[],
  name: string,
  format: ImageArchiveFormat
) => {
  if (format === "cbz") {
    const pages = images.filter((image) => "blob" in image);
    triggerDownload(await createCBZ(pages), `${name}.cbz`);
    return;
  }
  const entries = await Promise.all(
    images.flatMap((image, index) =>
      "blob" in image
        ? [
            image.blob
              .bytes()
              .then(
                (bytes) =>
                  [
                    `${String(index + 1).padStart(3, "0")}-${image.name}`,
                    bytes,
                  ] as const
              ),
          ]
        : []
    )
  );
  const archive = await zipAsync(Object.fromEntries(entries));
  triggerDownload(
    new Blob([new Uint8Array(archive)], { type: "application/zip" }),
    `${name}.zip`
  );
};

interface ExtractActionsProps {
  disabled: boolean;
  hasFile: boolean;
  hasResult: boolean;
  inspecting: boolean;
  onInspect: () => void;
  onReset: () => void;
  resetDisabled: boolean;
  submitting: boolean;
}

/** Runs the selected EPUB, or clears the result that has released it. */
const ExtractActions = ({
  disabled,
  hasFile,
  hasResult,
  inspecting,
  onInspect,
  onReset,
  resetDisabled,
  submitting,
}: ExtractActionsProps) => {
  const { t } = useAppIntl();
  const className = "h-auto min-h-10 px-3 py-2 text-center whitespace-normal";

  return hasResult ? (
    <Button
      className={className}
      size="lg"
      variant="outline"
      disabled={resetDisabled}
      onClick={onReset}
    >
      {t("extract.reset")}
    </Button>
  ) : (
    <>
      <ConversionSubmit pending={submitting} disabled={disabled}>
        {t(submitting ? "extract.submitting" : "extract.submit")}
      </ConversionSubmit>
      <Button
        className={className}
        size="lg"
        variant="outline"
        disabled={!hasFile || disabled}
        onClick={onInspect}
      >
        {t(inspecting ? "inspection.running" : "inspection.submit")}
      </Button>
    </>
  );
};

export const ExtractForm = () => {
  const fieldId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const intl = useAppIntl();
  const { locale, t } = intl;
  const [extractResult, setExtractResult, readExtractResult] =
    useDraftState<ExtractResult | null>("extract.result", null);
  const {
    error,
    success,
    isClientValidationBlocked,
    setError,
    setSuccess,
    setIsClientValidationBlocked,
    clearMessages,
    setValidationError,
    reportError,
  } = useConversionFeedback("extract");
  // A language switch mounts the form again while a request may be running,
  // so the request and the reset after it are shared state too.
  const [isSending, setIsSending] = useDraftState("extract.isSending", false);
  const [shouldResetForm, setShouldResetForm] = useDraftState(
    "extract.shouldResetForm",
    false
  );
  const [inspection, setInspection] = useDraftState<{
    report: Inspection;
    sourceName: string;
  } | null>("extract.inspection", null);
  // Marks a result nobody has seen, which can arrive while the page is away.
  const [isNewResult, setIsNewResult] = useDraftState(
    "extract.isNewResult",
    false
  );
  const [inspecting, setInspecting] = useDraftState(
    "extract.inspecting",
    false
  );
  const config = useAppConfigPromise();
  const { queue, readQueue, syncUploads, prepareUploads } =
    useConversionInput("extract");
  const [upload] = useUploadProgress(queue).files;

  const [selected, setSelected, readSelected] = useDraftState<string[]>(
    "extract.selected",
    []
  );
  const [transferred, setTransferred] = useDraftState("extract.transferred", 0);
  const [downloading, setDownloading] = useDraftState(
    "extract.downloading",
    false
  );
  const [downloadFormat, setDownloadFormat] = useDraftState<ImageArchiveFormat>(
    "extract.downloadFormat",
    "zip"
  );
  const [, setBuildValues, readBuildValues] = useDraftState(
    "build.values",
    getEmptyBuildValues()
  );
  const [, setBuildImport] = useDraftState<BuildImport | null>(
    "build.import",
    null
  );
  const [building, , readBuilding] = useDraftState("build.isSending", false);

  const clearResult = () => {
    setExtractResult((previous) => {
      for (const image of previous?.images ?? []) {
        if ("blob" in image) {
          URL.revokeObjectURL(image.url);
        }
      }
      return null;
    });
    setSelected([]);
    setTransferred(0);
  };

  const getExtractClientValidationError = async (
    file: UploadSource | null
  ): Promise<LocalizedText | null> => {
    if (!file) {
      return localized("extract.error.selectEpub");
    }
    if (!(
      file.type === "application/epub+zip" || /\.epub$/iu.test(file.name)
    )) {
      return localized("error.missingEpubFile");
    }
    const { maxUploadMB } = await config;
    if (maxUploadMB > 0 && file.size > maxUploadMB * 1024 * 1024) {
      return localized("error.requestTooLarge.known", { size: maxUploadMB });
    }
    return null;
  };

  const getConversionInput = async (file: UploadSource) => {
    const uploads = await prepareUploads([file]);
    if (uploads) {
      return { file, uploads };
    }
    if ("project" in file) {
      throw new ApiError("upload_unavailable", "");
    }
    return { file };
  };

  const mutation = useMutation({
    mutationFn: async (file: UploadSource) =>
      extractMutationFn(await getConversionInput(file)),
    onError: async (caughtError, file) => {
      if (draft.read().extractFile === file) {
        await reportError(caughtError);
      }
    },
    onSuccess: (result, file) => {
      if (draft.read().extractFile !== file) {
        return;
      }
      // The gallery and any Build inputs retain the successful project for
      // the remainder of the storage session.
      readQueue()?.reset(false);
      setExtractResult({ ...result, sourceName: file.name });
      setIsNewResult(true);
      setSuccess(localized("extract.success", { count: result.images.length }));
      draft.write({ extractFile: null });
      setShouldResetForm(true);
    },
  });

  const form = useForm({
    defaultValues: { extractFile: null as UploadSource | null },
    onSubmit: async ({ value }) => {
      if (isSending || inspecting) {
        return;
      }
      await whileRunning(setIsSending, async () => {
        const file = value.extractFile;
        const validationError = await getExtractClientValidationError(file);
        if (file !== draft.read().extractFile) {
          return;
        }
        if (validationError || !file) {
          setValidationError(
            validationError ?? localized("extract.error.selectEpub")
          );
          return;
        }

        setIsClientValidationBlocked(false);
        clearMessages();
        clearResult();
        await mutation.mutateAsync(file).catch(() => {
          // The mutation reports failures to the form.
        });
      });
    },
  });

  const draft = useFormDraft("extract.values", form);
  const select = useSelectionOrder("extract.selection");
  useEffect(() => {
    if (shouldResetForm) {
      form.reset({ extractFile: null });
      setShouldResetForm(false);
    }
  }, [form, setShouldResetForm, shouldResetForm]);

  const extractFile = useStore(form.store, (s) => s.values.extractFile);
  useEffect(() => {
    if (!extractFile && fileInput.current) {
      fileInput.current.value = "";
    }
  }, [extractFile]);

  const syncSelectedUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    const file = draft.read().extractFile;
    const validationError = await getExtractClientValidationError(file);
    if (directUploads && !signal.aborted && file === draft.read().extractFile) {
      syncUploads(file && !validationError ? [file] : []);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncSelectedUploads(controller.signal);
    return () => controller.abort();
  }, [config, extractFile]);

  const isSubmitting = useStore(form.store, (s) => s.isSubmitting) || isSending;
  const busy = isSubmitting || inspecting;
  const actionsDisabled = busy || isClientValidationBlocked;

  const handleSubmit: React.SubmitEventHandler<HTMLFormElement> = (e) => {
    e.preventDefault();
    void form.handleSubmit();
  };

  const handleInspect = async () => {
    const file = draft.read().extractFile;
    if (!file || busy) {
      return;
    }
    await whileRunning(setInspecting, async () => {
      setError(null);
      setInspection(null);
      const validationError = await getExtractClientValidationError(file);
      if (draft.read().extractFile !== file) {
        return;
      }
      if (validationError) {
        setValidationError(validationError);
        return;
      }

      try {
        const result = await inspectMutationFn(await getConversionInput(file));
        if (draft.read().extractFile === file) {
          setInspection({ report: result, sourceName: file.name });
        }
      } catch (caughtError) {
        if (draft.read().extractFile === file) {
          await reportError(caughtError, "inspection.failed");
        }
      }
    });
  };

  const handleExtractFileChange = async (file: File | null) => {
    const isLatest = select();
    draft.write({ extractFile: file });
    setInspection(null);
    clearResult();
    clearMessages();
    setIsClientValidationBlocked(false);
    if (!file) {
      readQueue()?.reset();
      return;
    }

    const validationError = await getExtractClientValidationError(file);
    if (isLatest() && validationError) {
      setValidationError(validationError);
    }
  };

  const handleReset = () => {
    void handleExtractFileChange(null);
    // The button goes away with the result, so keep the focus in the form.
    fileInput.current?.focus();
  };

  const handleCardDropFiles = async (droppedFiles: readonly File[]) => {
    const droppedEpub = droppedFiles.find((file) =>
      /\.epub$/iu.test(file.name)
    );
    if (!droppedEpub) {
      setError(localized("extract.dropEpub"));
      return;
    }
    await handleExtractFileChange(droppedEpub);
  };

  const { isDragOver: isFormDragOver, dragProps } = useDrop((files) => {
    if (fileInput.current?.disabled === false) {
      return handleCardDropFiles(files);
    }
  }, busy);

  const extractedPreviewItems = (extractResult?.images ?? []).map(
    (image, index) => ({
      ...image,
      sourceIndex: image.sourceIndex ?? index,
      key: "source" in image ? image.source.id : image.url + index,
      sizeLabel: formatSizeLabel(
        locale,
        "blob" in image ? image.blob.size : image.source.size
      ),
    })
  );
  const selectedImages = extractedPreviewItems.filter((image) =>
    selected.includes(image.key)
  );
  const changeSelection = (keys: string[]) => {
    setSelected(keys);
    setTransferred(0);
  };
  const toggleSelection = (key: string) =>
    changeSelection(
      selected.includes(key)
        ? selected.filter((item) => item !== key)
        : [...selected, key]
    );

  const handleDownloadImage: React.MouseEventHandler<HTMLButtonElement> = (
    e
  ) => {
    const image = extractedPreviewItems.find(
      ({ key }) => key === e.currentTarget.dataset.imageKey
    );
    if (image) {
      if ("blob" in image) {
        triggerDownload(image.blob, image.name);
      } else {
        triggerURLDownload(image.url, image.name);
      }
    }
  };

  /** Archives images in their order, named after the title if there is one. */
  const downloadArchive = (
    images: typeof extractedPreviewItems,
    title?: string
  ) =>
    whileRunning(setDownloading, async () => {
      setError(null);
      try {
        if (extractResult && "project" in extractResult) {
          const { url, filename } = await downloadExtractedSelection(
            {
              assets: images.map(({ key }) => key),
              project: extractResult.project,
            },
            downloadFormat === "zip" ? {} : { format: downloadFormat, title }
          );
          triggerURLDownload(url, filename);
        } else {
          await downloadLocalImages(
            images,
            title ?? "selected-images",
            downloadFormat
          );
        }
      } catch (caughtError) {
        await reportError(caughtError);
      }
    });

  const handleDownloadAllImages = async () => {
    if (!extractResult || downloading) {
      return;
    }
    if (downloadFormat === "zip") {
      if ("project" in extractResult) {
        if (extractResult.archive) {
          setError(null);
          triggerURLDownload(
            extractedAssetURL(extractResult.project, extractResult.archive),
            extractResult.zipFilename
          );
        }
        return;
      }
      if (extractResult.zipBlob) {
        setError(null);
        triggerDownload(extractResult.zipBlob, extractResult.zipFilename);
        return;
      }
    }
    await downloadArchive(
      extractedPreviewItems,
      extractResult.zipFilename.replace(/\.zip$/iu, "")
    );
  };

  const handleDownloadSelected = async () => {
    if (extractResult && selectedImages.length > 0 && !downloading) {
      await downloadArchive(selectedImages);
    }
  };

  const handleTransfer = async () => {
    if (!extractResult || selectedImages.length === 0) {
      return;
    }
    setError(null);
    const limits = await config;
    // The result, the selection, or the build may have changed while the
    // limits were on the way.
    if (
      readExtractResult() !== extractResult ||
      readSelected() !== selected ||
      readBuilding()
    ) {
      return;
    }
    const { buildAssets } = readBuildValues();
    const imported = selectedImages.map((image) => {
      const existing = buildAssets
        .filter(isBuildAsset)
        .find(
          ({ importKey, file }) =>
            importKey === image.key ||
            ("source" in image && file === image.source)
        );
      if (existing) {
        return existing;
      }
      const file =
        "source" in image
          ? image.source
          : new File([image.blob], image.name, { type: image.mimeType });
      const asset = createBuildAsset(file);
      return {
        ...asset,
        importKey: image.key,
        options: image.page
          ? { placement: image.page.placement, split: "keep" as const }
          : asset.options,
      };
    });
    const nextAssets = [
      ...buildAssets,
      ...imported.filter((asset) => !buildAssets.includes(asset)),
    ];
    const limitError = validateBuildEntries(nextAssets, limits);
    if (limitError) {
      setError(limitError);
      return;
    }
    setBuildValues((previous) => ({ ...previous, buildAssets: nextAssets }));
    if (extractResult.metadata) {
      const chapters = importChapterMarkers(
        extractResult.chapters ?? [],
        new Map(
          selectedImages.map(({ sourceIndex }, index) => [
            sourceIndex,
            imported[index].id,
          ])
        ),
        "project" in extractResult
          ? extractResult.project
          : extractedPreviewItems[0].key
      );
      const coverIndex = selectedImages.findIndex(({ page }) => page?.cover);
      const firstViewport = selectedImages[0]?.page?.viewport;
      const uniform =
        firstViewport &&
        selectedImages.every(
          ({ page }) =>
            page?.viewport?.width === firstViewport.width &&
            page.viewport.height === firstViewport.height
        );
      setBuildImport({
        chapters,
        coverAssetId: imported[coverIndex]?.id,
        direction: extractResult.readingDirection,
        metadata: extractResult.metadata,
        project: "project" in extractResult ? extractResult.project : undefined,
        viewport: {
          height: uniform ? String(firstViewport.height) : "",
          mode: uniform ? "manual" : "original",
          normalizeRaster: false,
          width: uniform ? String(firstViewport.width) : "",
        },
      });
    }
    setTransferred(imported.length);
  };

  const sourceName = extractResult?.sourceName ?? extractResult?.title;

  return (
    <Card className="relative grid min-w-0 gap-4 p-fluid-sm" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("extract.dropOverlay")} />}

      <UploadFeedback queue={queue} disabled={busy} />

      <form onSubmit={handleSubmit}>
        <ConversionControls
          picker={
            <form.Field
              name="extractFile"
              validators={{
                onSubmit: ({ value }) =>
                  value ? undefined : localized("extract.error.selectEpub"),
              }}
            >
              {(field) => (
                <UploadPicker
                  ref={fileInput}
                  error={field.state.meta.errors[0]?.(intl)}
                  id={`${fieldId}-epub`}
                  accept=".epub,application/epub+zip"
                  ctaText={t(
                    extractResult
                      ? "extract.epubPicker.replace"
                      : "extract.epubPicker.cta"
                  )}
                  label={t("extract.epub")}
                  hasSelection={!!extractFile || !!extractResult}
                  help={<p className="m-0">{t("extract.epubPicker.helper")}</p>}
                  limitKinds={[
                    "requestSize",
                    "assetSize",
                    "imagePixels",
                    "timeout",
                  ]}
                  limitTitle={t("extract.limits.title")}
                  selected={
                    !extractFile && sourceName
                      ? t("extract.source", { name: sourceName })
                      : t("extract.selected", {
                          name: extractFile?.name ?? t("extract.selectedNone"),
                        })
                  }
                  uploadBar={
                    upload?.file === extractFile && (
                      <FileUploadBar progress={upload} />
                    )
                  }
                  disabled={busy}
                  onFileChange={handleExtractFileChange}
                />
              )}
            </form.Field>
          }
          actions={
            <>
              <ExtractActions
                disabled={actionsDisabled}
                hasFile={!!extractFile}
                hasResult={!!extractResult}
                inspecting={inspecting}
                onInspect={handleInspect}
                onReset={handleReset}
                resetDisabled={downloading}
                submitting={isSubmitting}
              />
              {/* The gallery shows errors next to its own actions. */}
              <ConversionFeedback
                error={extractResult ? null : error}
                success={success}
              />
            </>
          }
        >
          <DiscardUploads
            queue={queue}
            disabled={busy || downloading || building}
            onDiscard={() => {
              readQueue()?.discardAll();
              void handleExtractFileChange(null);
              setBuildValues((previous) => ({
                ...previous,
                buildAssets: previous.buildAssets.filter(
                  (entry) =>
                    !isBuildAsset(entry) ||
                    !("project" in entry.file) ||
                    entry.file.input
                ),
              }));
              setBuildImport((previous) =>
                previous?.project ? null : previous
              );
            }}
          />
        </ConversionControls>
      </form>

      {inspection && (
        <InspectionReport
          collapsed={!!extractResult}
          report={inspection.report}
          sourceName={inspection.sourceName}
        />
      )}
      {extractResult && (
        <ExtractedImagesGallery
          error={error?.(intl)}
          isNew={isNewResult}
          items={extractedPreviewItems}
          onSeen={() => setIsNewResult(false)}
          onSelectionChange={changeSelection}
          sourceName={sourceName}
          downloadFormat={downloadFormat}
          onDownloadFormat={setDownloadFormat}
          onDownloadAllImages={
            canDownloadAll(extractResult, downloadFormat)
              ? handleDownloadAllImages
              : undefined
          }
          onDownloadImage={handleDownloadImage}
          readingDirection={extractResult.readingDirection}
          spreadStartIndex={extractResult.spreadStartIndex}
          viewerTitle={extractResult.title}
          selected={selected}
          onToggle={toggleSelection}
          onDownloadSelected={handleDownloadSelected}
          onTransfer={handleTransfer}
          downloading={downloading}
          hasMetadata={!!extractResult.metadata}
          transferDisabled={building || transferred > 0}
          transferred={transferred}
        />
      )}
    </Card>
  );
};
