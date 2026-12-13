"use client";

import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useCallback, useEffect, useEffectEvent, useId, useMemo } from "react";

import { formatSizeLabel } from "#lib/format";
import {
  useAppConfigPromise,
  useAppIntl,
  useDrop,
  useImageDimensions,
} from "#lib/hooks";
import { localized } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import type { ExtractedImage, ExtractResult } from "#lib/mutations";
import {
  ApiError,
  extractMutationFn,
  getApiErrorMessage,
} from "#lib/mutations";
import { triggerDownload } from "#lib/utils";

import {
  useDraftState,
  useDraftUploads,
  useFormDraft,
  useSelectionOrder,
  whileRunning,
} from "../editor/editor-state";
import { UploadStatus } from "../editor/upload-status";
import { LimitNotes } from "../limit-notes";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropOverlay } from "../ui/drop-overlay";
import { FilePicker } from "../ui/file-picker";
import { ExtractedImagesGallery } from "./extracted-images-gallery";

const uploadFile = (file: File) => Promise.resolve(file);

// Stable, since the form's effects depend on the images.
const noImages: ExtractedImage[] = [];

export const ExtractForm = () => {
  const fieldId = useId();
  const intl = useAppIntl();
  const { format, t } = intl;
  const [extractedImages, setExtractedImages] = useDraftState<ExtractedImage[]>(
    "extract.images",
    noImages
  );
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

  const config = useAppConfigPromise();
  const uploads = useDraftUploads("extract");

  const getExtractClientValidationError = useCallback(
    async (file: File | null): Promise<LocalizedText | null> => {
      if (!file) {
        return localized("extract.error.selectEpub");
      }

      const isEpub =
        file.type === "application/epub+zip" || /\.epub$/iu.test(file.name);
      if (!isEpub) {
        return localized("error.missingEpubFile");
      }

      const { maxUploadMB } = await config;
      if (maxUploadMB > 0) {
        const maxUploadBytes = maxUploadMB * 1024 * 1024;
        if (file.size > maxUploadBytes) {
          return localized("error.requestTooLarge.known", {
            size: maxUploadMB,
          });
        }
      }

      return null;
    },
    [config]
  );

  const setClientValidationError = useCallback(
    (message: LocalizedText) => {
      setError(() => message);
      setSuccess(null);
      setExtractedImages([]);
      setExtractResult(null);
      setIsClientValidationBlocked(true);
    },
    [
      setError,
      setExtractResult,
      setExtractedImages,
      setIsClientValidationBlocked,
      setSuccess,
    ]
  );

  const clearClientValidationBlock = useCallback(() => {
    setIsClientValidationBlocked(false);
  }, [setIsClientValidationBlocked]);

  const mutation = useMutation({
    mutationFn: async (params: Parameters<typeof extractMutationFn>[0]) => {
      const { directUploads } = await config;
      if (!directUploads) {
        return extractMutationFn(params);
      }
      const queue = uploads.sync([params.file], uploadFile);
      if (!queue) {
        throw new ApiError("missing_epub_file", "");
      }
      return extractMutationFn({ ...params, uploads: await queue.ready() });
    },
    onError: async (caughtError) => {
      clearClientValidationBlock();
      const limits = await config;
      setError(() =>
        getApiErrorMessage(caughtError, {
          defaultMessageKey: "error.extractFailed",
          maxAssetBytes: limits.maxAssetBytes,
          maxImageLongEdge: limits.maxImageLongEdge,
          maxImagePixels: limits.maxImagePixels,
          maxPages: limits.maxPages,
          maxUploadMB: limits.maxUploadMB,
          requestTimeoutMs: limits.requestTimeoutMs,
        })
      );
      setSuccess(null);
      setExtractedImages([]);
      setExtractResult(null);
    },
    onSuccess: (result) => {
      clearClientValidationBlock();
      uploads.read()?.reset();
      setExtractedImages(result.images);
      setExtractResult(result);
      setSuccess(() =>
        localized("extract.success", { count: result.images.length })
      );
      setShouldResetForm(true);
    },
  });

  const form = useForm({
    defaultValues: {
      extractFile: null as File | null,
    },
    onSubmit: async ({ value }) => {
      if (isSending) {
        return;
      }

      await whileRunning(setIsSending, async () => {
        const validationError = await getExtractClientValidationError(
          value.extractFile
        );
        if (validationError) {
          setClientValidationError(validationError);
          return;
        }

        const selectedFile = value.extractFile;
        if (!selectedFile) {
          setClientValidationError(localized("extract.error.selectEpub"));
          return;
        }

        clearClientValidationBlock();
        setError(null);
        setSuccess(null);
        setExtractedImages([]);
        setExtractResult(null);
        await mutation.mutateAsync({ file: selectedFile });
      });
    },
  });

  // Restores the draft first, so a reset that waited for this page is saved.
  const draft = useFormDraft("extract.values", form);
  const select = useSelectionOrder("extract.selection");

  useEffect(() => {
    if (!shouldResetForm) {
      return;
    }

    form.reset({ extractFile: null });
    setShouldResetForm(false);
  }, [form, setShouldResetForm, shouldResetForm]);

  const extractFilename = useStore(
    form.store,
    (s) => s.values.extractFile?.name
  );
  const extractFile = useStore(form.store, (s) => s.values.extractFile);

  const syncUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    if (!directUploads || signal.aborted) {
      return;
    }
    const file = draft.read().extractFile;
    const validationError = await getExtractClientValidationError(file);
    if (!signal.aborted) {
      uploads.sync(file && !validationError ? [file] : [], uploadFile);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncUploads(controller.signal);
    return () => controller.abort();
  }, [config, extractFile]);

  const isSubmitting = useStore(form.store, (s) => s.isSubmitting) || isSending;

  const handleSubmit = useCallback<React.SubmitEventHandler<HTMLFormElement>>(
    (e) => {
      e.preventDefault();
      form.handleSubmit();
    },
    [form]
  );

  const handleExtractFileChange = useCallback(
    async (file: File | null) => {
      const isLatest = select();
      form.setFieldValue("extractFile", file);

      const validationError = await getExtractClientValidationError(file);
      if (!isLatest()) {
        return;
      }
      if (validationError) {
        setClientValidationError(validationError);
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      setExtractedImages([]);
      setExtractResult(null);
    },
    [
      clearClientValidationBlock,
      form,
      getExtractClientValidationError,
      select,
      setClientValidationError,
      setError,
      setExtractResult,
      setExtractedImages,
      setSuccess,
    ]
  );

  const handleCardDropFiles = useCallback(
    async (droppedFiles: readonly File[]) => {
      const droppedEpub = droppedFiles.find((file) =>
        /\.epub$/iu.test(file.name)
      );
      if (!droppedEpub) {
        setClientValidationError(localized("extract.dropEpub"));
        return;
      }

      const isLatest = select();
      const validationError =
        await getExtractClientValidationError(droppedEpub);
      // A newer pick or drop, perhaps on another language's page, wins.
      if (!isLatest()) {
        return;
      }
      if (validationError) {
        setClientValidationError(validationError);
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      setExtractedImages([]);
      setExtractResult(null);
      // A language switch may come while the limits are on the way.
      draft.write({ ...draft.read(), extractFile: droppedEpub });
    },
    [
      clearClientValidationBlock,
      draft,
      getExtractClientValidationError,
      select,
      setClientValidationError,
      setError,
      setExtractResult,
      setExtractedImages,
      setSuccess,
    ]
  );

  const { isDragOver: isFormDragOver, dragProps } = useDrop(
    handleCardDropFiles,
    isSubmitting
  );

  const extractedPreviewItems = useMemo(
    () =>
      extractedImages.map((image) => ({
        ...image,
        key: `${image.name}:${image.blob.size}`,
        sizeLabel: formatSizeLabel(format, image.blob.size),
      })),
    [extractedImages, format]
  );

  const revalidateIfBlocked = useEffectEvent(async (signal: AbortSignal) => {
    if (!isClientValidationBlocked) {
      return;
    }

    const validationError = await getExtractClientValidationError(extractFile);
    if (signal.aborted) {
      return;
    }

    if (validationError) {
      setError(() => validationError);
      return;
    }

    setIsClientValidationBlocked(false);
    setError(null);
  });

  useEffect(() => {
    const controller = new AbortController();
    void revalidateIfBlocked(controller.signal);
    return () => {
      controller.abort();
    };
  }, [extractFile]);
  const dimensionTargets = useMemo(
    () =>
      extractedPreviewItems.map((item) => ({ blob: item.blob, key: item.key })),
    [extractedPreviewItems]
  );
  const previewDimensions = useImageDimensions(dimensionTargets);

  const handleDownloadImage = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      const { imageKey } = (e.currentTarget as HTMLButtonElement).dataset;
      const image = extractedPreviewItems.find((img) => img.key === imageKey);
      if (image) {
        triggerDownload(image.blob, image.name);
      }
    },
    [extractedPreviewItems]
  );

  const handleDownloadAllImages = useCallback(() => {
    if (extractResult) {
      triggerDownload(extractResult.zipBlob, extractResult.zipFilename);
    }
  }, [extractResult]);

  return (
    <Card className="relative min-w-0 space-y-2 p-fluid-sm" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("extract.dropOverlay")} />}

      <LimitNotes
        kinds={["requestSize", "assetSize", "imagePixels", "timeout"]}
        title={t("extract.limits.title")}
      />

      <form className="grid gap-4" onSubmit={handleSubmit}>
        <form.Field
          name="extractFile"
          validators={{
            onSubmit: ({ value }) =>
              value ? undefined : localized("extract.error.selectEpub"),
          }}
        >
          {(field) => (
            <div className="grid gap-1.5 font-medium">
              <label
                id={`${fieldId}-epub-label`}
                className="m-0"
                htmlFor={`${fieldId}-epub`}
              >
                {t("extract.epub")}{" "}
                <span className="text-destructive" aria-hidden="true">
                  *
                </span>
                <span className="sr-only">{t("common.required")}</span>
              </label>
              <FilePicker
                id={`${fieldId}-epub`}
                accept=".epub,application/epub+zip"
                ctaText={t("extract.epubPicker.cta")}
                helperText={t("extract.epubPicker.helper")}
                aria-labelledby={`${fieldId}-epub-label`}
                aria-required="true"
                disabled={isSubmitting}
                onFileChange={handleExtractFileChange}
              />
              {field.state.meta.errors.length > 0 && (
                <p className="m-0 text-sm font-medium text-destructive">
                  {field.state.meta.errors[0]?.(intl)}
                </p>
              )}
            </div>
          )}
        </form.Field>

        <p className="m-0 text-muted-foreground">
          {t("extract.selected", {
            name: extractFilename ?? t("extract.selectedNone"),
          })}
        </p>

        <UploadStatus queue={uploads.queue} disabled={isSubmitting} />
        <Button
          size="lg"
          type="submit"
          disabled={isSubmitting || isClientValidationBlocked}
        >
          {isSubmitting && (
            <span
              aria-hidden="true"
              className="size-4 animate-spin rounded-full border-2 border-primary-foreground/35 border-t-primary-foreground"
            />
          )}
          <span>
            {t(isSubmitting ? "extract.submitting" : "extract.submit")}
          </span>
        </Button>
      </form>

      {extractedImages.length > 0 && (
        <ExtractedImagesGallery
          extractedCount={extractedImages.length}
          items={extractedPreviewItems}
          previewDimensions={previewDimensions}
          onDownloadAllImages={handleDownloadAllImages}
          onDownloadImage={handleDownloadImage}
          readingDirection={extractResult?.readingDirection ?? "rtl"}
          spreadStartIndex={extractResult?.spreadStartIndex ?? 0}
          viewerTitle={extractResult?.title ?? "Untitled"}
        />
      )}
      {error && (
        <p className="mb-0 font-medium text-destructive">{error(intl)}</p>
      )}
      {success && (
        <p className="mb-0 font-medium text-success">{success(intl)}</p>
      )}
    </Card>
  );
};
