"use client";

import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useEffect, useEffectEvent, useId, useRef } from "react";

import type { BuildImport } from "#components/build/build-draft";
import { getEmptyBuildValues } from "#components/build/build-draft";
import {
  ConversionControls,
  ConversionSubmit,
} from "#components/editor/conversion-controls";
import { UploadPicker } from "#components/editor/upload-picker";
import {
  DiscardUploads,
  FileUploadBar,
  UploadErrors,
  useUploadProgress,
} from "#components/editor/upload-status";
import { createBuildAsset, isBuildAsset } from "#lib/build";
import { importChapterMarkers } from "#lib/build-chapters";
import { formatSizeLabel } from "#lib/format";
import { useAppConfigPromise, useAppIntl, useDrop } from "#lib/hooks";
import { localized } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import type { Inspection } from "#lib/inspection";
import type { ExtractedImage, ExtractResult } from "#lib/mutations";
import {
  ApiError,
  downloadExtractedSelection,
  extractedAssetURL,
  extractMutationFn,
  getApiErrorMessage,
  inspectMutationFn,
} from "#lib/mutations";
import type { UploadSource } from "#lib/uploads";
import { triggerDownload, triggerURLDownload } from "#lib/utils";
import { zipAsync } from "#lib/zip";

import {
  useDraftState,
  useDraftUploads,
  useFormDraft,
  useSelectionOrder,
  whileRunning,
} from "../editor/editor-state";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropOverlay } from "../ui/drop-overlay";
import { ExtractedImagesGallery } from "./extracted-images-gallery";
import { InspectionReport } from "./inspection-report";

const uploadFile = (file: File) => Promise.resolve(file);

const downloadAllHandler = (result: ExtractResult, download: () => void) =>
  "project" in result && !result.archive ? undefined : download;

const downloadLocalImages = async (
  images: ExtractedImage[],
  filename: string
) => {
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
    filename
  );
};

export const ExtractForm = () => {
  const fieldId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const intl = useAppIntl();
  const { format, t } = intl;
  const [extractResult, setExtractResult] = useDraftState<ExtractResult | null>(
    "extract.result",
    null
  );
  // Messages are kept as formatters, so they are set through an updater
  // function and re-rendered in the current locale.
  const [error, setError] = useDraftState<LocalizedText | null>(
    "extract.error",
    null
  );
  const [isClientValidationBlocked, setIsClientValidationBlocked] =
    useDraftState("extract.isClientValidationBlocked", false);
  // A language switch mounts the form again while a request may be running,
  // so the request and the reset after it are shared state too.
  const [isSending, setIsSending] = useDraftState("extract.isSending", false);
  const [shouldResetForm, setShouldResetForm] = useDraftState(
    "extract.shouldResetForm",
    false
  );
  const [success, setSuccess] = useDraftState<LocalizedText | null>(
    "extract.success",
    null
  );

  const [inspection, setInspection] = useDraftState<Inspection | null>(
    "extract.inspection",
    null
  );
  const [inspecting, setInspecting] = useDraftState(
    "extract.inspecting",
    false
  );
  const config = useAppConfigPromise();
  const uploads = useDraftUploads("extract");
  const [upload] = useUploadProgress(uploads.queue).files;

  const [selected, setSelected] = useDraftState<string[]>(
    "extract.selected",
    []
  );
  const [transferred, setTransferred] = useDraftState("extract.transferred", 0);
  const [downloading, setDownloading] = useDraftState(
    "extract.downloading",
    false
  );
  const [buildValues, setBuildValues] = useDraftState(
    "build.values",
    getEmptyBuildValues()
  );
  const [, setBuildImport] = useDraftState<BuildImport | null>(
    "build.import",
    null
  );
  const [building] = useDraftState("build.isSending", false);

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

  const reportError = async (
    caughtError: unknown,
    defaultMessageKey:
      | "error.extractFailed"
      | "inspection.failed" = "error.extractFailed"
  ) => {
    const limits = await config;
    setError(() =>
      getApiErrorMessage(caughtError, {
        defaultMessageKey,
        maxAssetBytes: limits.maxAssetBytes,
        maxImageLongEdge: limits.maxImageLongEdge,
        maxImagePixels: limits.maxImagePixels,
        maxPages: limits.maxPages,
        maxUploadMB: limits.maxUploadMB,
        requestTimeoutMs: limits.requestTimeoutMs,
      })
    );
  };

  const getConversionInput = async (file: UploadSource) => {
    const { directUploads } = await config;
    if (!directUploads) {
      if ("project" in file) {
        throw new ApiError("upload_unavailable", "");
      }
      return { file };
    }
    const queue = uploads.sync([file], uploadFile);
    if (!queue) {
      throw new ApiError("missing_epub_file", "");
    }
    return { file, uploads: await queue.ready() };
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
      uploads.read()?.reset(false);
      setExtractResult(result);
      setSuccess(() =>
        localized("extract.success", { count: result.images.length })
      );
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
          setError(
            () => validationError ?? localized("extract.error.selectEpub")
          );
          setIsClientValidationBlocked(true);
          return;
        }

        setIsClientValidationBlocked(false);
        setError(null);
        setSuccess(null);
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

  const syncUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    const file = draft.read().extractFile;
    const validationError = await getExtractClientValidationError(file);
    if (directUploads && !signal.aborted && file === draft.read().extractFile) {
      uploads.sync(file && !validationError ? [file] : [], uploadFile);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncUploads(controller.signal);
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
        setError(() => validationError);
        setIsClientValidationBlocked(true);
        return;
      }

      try {
        const result = await inspectMutationFn(await getConversionInput(file));
        if (draft.read().extractFile === file) {
          setInspection(result);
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
    setSuccess(null);
    setError(null);
    setIsClientValidationBlocked(false);
    if (!file) {
      uploads.read()?.reset();
      return;
    }

    const validationError = await getExtractClientValidationError(file);
    if (isLatest() && validationError) {
      setError(() => validationError);
      setIsClientValidationBlocked(true);
    }
  };

  const handleCardDropFiles = async (droppedFiles: readonly File[]) => {
    const droppedEpub = droppedFiles.find((file) =>
      /\.epub$/iu.test(file.name)
    );
    if (!droppedEpub) {
      setError(() => localized("extract.dropEpub"));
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
        format,
        "blob" in image ? image.blob.size : image.source.size
      ),
    })
  );
  const selectedImages = extractedPreviewItems.filter((image) =>
    selected.includes(image.key)
  );
  const toggleSelection = (key: string) => {
    setSelected((previous) =>
      previous.includes(key)
        ? previous.filter((item) => item !== key)
        : [...previous, key]
    );
    setTransferred(0);
  };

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

  const handleDownloadAllImages = async () => {
    if (extractResult && !downloading) {
      if ("project" in extractResult) {
        if (extractResult.archive) {
          triggerURLDownload(
            extractedAssetURL(extractResult.project, extractResult.archive),
            extractResult.zipFilename
          );
        }
      } else if (extractResult.zipBlob) {
        triggerDownload(extractResult.zipBlob, extractResult.zipFilename);
      } else {
        await whileRunning(setDownloading, async () => {
          try {
            await downloadLocalImages(
              extractResult.images,
              extractResult.zipFilename
            );
          } catch (caughtError) {
            await reportError(caughtError);
          }
        });
      }
    }
  };

  const handleDownloadSelected = async () => {
    if (!extractResult || selectedImages.length === 0 || downloading) {
      return;
    }
    await whileRunning(setDownloading, async () => {
      setError(null);
      try {
        if ("project" in extractResult) {
          const { url, filename } = await downloadExtractedSelection({
            assets: selectedImages.map(({ key }) => key),
            project: extractResult.project,
          });
          triggerURLDownload(url, filename);
        } else {
          await downloadLocalImages(selectedImages, "selected-images.zip");
        }
      } catch (caughtError) {
        await reportError(caughtError);
      }
    });
  };

  const handleTransfer = () => {
    if (!extractResult || selectedImages.length === 0) {
      return;
    }
    const imported = selectedImages.map((image) => {
      const existing = buildValues.buildAssets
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
    setBuildValues((previous) => ({
      ...previous,
      buildAssets: [
        ...previous.buildAssets,
        ...imported.filter((asset) => !previous.buildAssets.includes(asset)),
      ],
    }));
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

  return (
    <Card className="relative grid min-w-0 gap-4 p-fluid-sm" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("extract.dropOverlay")} />}

      <UploadErrors queue={uploads.queue} disabled={busy} />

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
                  ctaText={t("extract.epubPicker.cta")}
                  label={t("extract.epub")}
                  hasSelection={!!extractFile}
                  help={<p className="m-0">{t("extract.epubPicker.helper")}</p>}
                  limitKinds={[
                    "requestSize",
                    "assetSize",
                    "imagePixels",
                    "timeout",
                  ]}
                  limitTitle={t("extract.limits.title")}
                  selected={t("extract.selected", {
                    name: extractFile?.name ?? t("extract.selectedNone"),
                  })}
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
              <ConversionSubmit
                pending={isSubmitting}
                disabled={actionsDisabled}
              >
                {t(isSubmitting ? "extract.submitting" : "extract.submit")}
              </ConversionSubmit>
              <Button
                className="h-auto min-h-10 px-3 py-2 text-center whitespace-normal"
                size="lg"
                variant="outline"
                disabled={!extractFile || actionsDisabled}
                onClick={handleInspect}
              >
                {t(inspecting ? "inspection.running" : "inspection.submit")}
              </Button>
              {error && (
                <p
                  aria-live="polite"
                  className="m-0 text-sm font-medium text-destructive"
                >
                  {error(intl)}
                </p>
              )}
              {success && (
                <p
                  aria-live="polite"
                  className="m-0 text-sm font-medium text-success"
                >
                  {success(intl)}
                </p>
              )}
            </>
          }
        >
          <DiscardUploads
            queue={uploads.queue}
            disabled={busy || downloading || building}
            onDiscard={() => {
              uploads.read()?.discardAll();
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

      {inspection && <InspectionReport report={inspection} />}
      {extractResult && (
        <ExtractedImagesGallery
          items={extractedPreviewItems}
          onDownloadAllImages={downloadAllHandler(
            extractResult,
            handleDownloadAllImages
          )}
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
