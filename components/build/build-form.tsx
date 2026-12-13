"use client";

import {
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useFormatter, useLocale } from "next-intl";
import {
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { UploadPicker } from "#components/editor/upload-picker";
import { DiscardUploads, UploadStatus } from "#components/editor/upload-status";
import { getSafeImageConcurrency, mapConcurrent } from "#lib/async";
import {
  compareFilesByLastModified,
  compareFilesByName,
  getFileImagePixels,
  validateSelectedBuildFiles,
} from "#lib/build";
import { getSpreadStartIndex } from "#lib/comic-viewer";
import type { ComicViewerSpreadPosition } from "#lib/comic-viewer";
import { formatLanguageName } from "#lib/format";
import {
  useAppConfig,
  useAppConfigPromise,
  useAppIntl,
  useDrop,
} from "#lib/hooks";
import { localized, resolveEpubLanguage } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import { compressImageFile } from "#lib/image";
import { ApiError, buildMutationFn, getApiErrorMessage } from "#lib/mutations";
import type { UploadSource } from "#lib/uploads";
import { triggerDownload, triggerURLDownload } from "#lib/utils";

import { ComicViewerDialog } from "../comic-viewer/comic-viewer-dialog";
import {
  useDraftState,
  useDraftUploads,
  useFormDraft,
  whileRunning,
} from "../editor/editor-state";
import { LimitNotes } from "../limit-notes";
import { AddableSortableTextFields } from "../ui/addable-sortable-text-fields";
import type { SortableTextFieldItem } from "../ui/addable-sortable-text-fields";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropOverlay } from "../ui/drop-overlay";
import { SelectInput } from "../ui/select-input";
import { TextInput } from "../ui/text-input";
import { getEmptyBuildValues } from "./build-draft";
import {
  BuildViewportControls,
  getBuildViewport,
} from "./build-viewport-controls";
import { SortableImagePreviewList } from "./sortable-image-preview-list";
import { useBuildImagePreviews } from "./use-build-image-previews";

const getViewerFirstPageSpread = (
  cover: boolean,
  spread: string
): ComicViewerSpreadPosition => {
  if (cover || spread === "center") {
    return "center";
  }

  return spread === "left" ? "left" : "right";
};

// A new field takes an ID none of the current ones has, including those of a
// form taken back from its draft.
const createAuthorField = (
  authors: readonly SortableTextFieldItem[]
): SortableTextFieldItem => {
  const last = Math.max(
    0,
    ...authors.map(({ id }) => Number(id.replace("author-", "")) || 0)
  );
  return { id: `author-${last + 1}`, value: "" };
};

interface EpubLanguageSelectProps {
  disabled: boolean;
  id: string;
  /** True once the user picked a language, which then stays. */
  isPicked: boolean;
  onDefault: (language: string) => void;
  onPick: (language: string) => void;
  value: string;
}

// The supported languages come from the environment of the running server, so
// only this select waits for them.
const EpubLanguageSelect = ({
  disabled,
  id,
  isPicked,
  onDefault,
  onPick,
  value,
}: EpubLanguageSelectProps) => {
  const format = useFormatter();
  const locale = useLocale();
  const { supportedLanguages } = useAppConfig();
  // The EPUB language follows the interface language until the user picks one.
  const defaultLanguage = resolveEpubLanguage(locale, supportedLanguages);

  useEffect(() => {
    if (!isPicked && value !== defaultLanguage) {
      onDefault(defaultLanguage);
    }
  }, [defaultLanguage, isPicked, onDefault, value]);

  return (
    <SelectInput
      disabled={disabled}
      id={id}
      onValueChange={onPick}
      value={value || defaultLanguage}
    >
      {supportedLanguages.map((code) => (
        <option key={code} value={code}>
          {formatLanguageName(format, code)}
        </option>
      ))}
    </SelectInput>
  );
};

export const BuildForm = () => {
  const fieldId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const intl = useAppIntl();
  const { t } = intl;
  const locale = useLocale();
  // Messages are kept as formatters, so they are set through an updater
  // function and re-rendered in the current locale.
  const [error, setError] = useDraftState<LocalizedText | null>(
    "build.error",
    null
  );
  const [isClientValidationBlocked, setIsClientValidationBlocked] =
    useDraftState("build.isClientValidationBlocked", false);
  // A language switch mounts the form again while a request may be running,
  // so the request and the reset after it are shared state too.
  const [isSending, setIsSending] = useDraftState("build.isSending", false);
  const [shouldResetForm, setShouldResetForm] = useDraftState(
    "build.shouldResetForm",
    false
  );
  const [success, setSuccess] = useDraftState<LocalizedText | null>(
    "build.success",
    null
  );

  const config = useAppConfigPromise();
  const uploads = useDraftUploads("build");

  const prepareUpload = async (file: File): Promise<File> => {
    const { maxImageLongEdge, maxImagePixels } = await config;
    let prepared: File;
    try {
      prepared =
        maxImageLongEdge > 0
          ? await compressImageFile(file, maxImageLongEdge)
          : file;
    } catch {
      throw new ApiError("upload_image_preparation_failed", "");
    }
    if (maxImagePixels > 0) {
      let pixels: number;
      try {
        pixels = await getFileImagePixels(prepared);
      } catch {
        throw new ApiError("upload_image_pixels_unreadable", "");
      }
      if (pixels > maxImagePixels) {
        throw new ApiError("image_pixels_limit_exceeded", "");
      }
    }
    return prepared;
  };

  const getBuildClientValidationError = useCallback(
    async (files: UploadSource[]): Promise<LocalizedText | null> => {
      if (files.length === 0) {
        return localized("error.noImagesProvided");
      }

      const { maxAssetBytes, maxPages, maxUploadMB } = await config;
      return validateSelectedBuildFiles(files, {
        maxAssetBytes,
        maxPages,
        maxUploadMB,
      });
    },
    [config]
  );

  const getImagePixelsValidationError = useCallback(
    async (files: File[]): Promise<LocalizedText | null> => {
      const { maxImagePixels } = await config;
      if (maxImagePixels <= 0) {
        return null;
      }

      for (const file of files) {
        let pixels: number;
        try {
          pixels = await getFileImagePixels(file);
        } catch {
          return localized("build.error.pixelsUnreadable");
        }

        if (pixels > maxImagePixels) {
          return localized("error.imagePixelsLimit.known", {
            max: maxImagePixels,
          });
        }
      }

      return null;
    },
    [config]
  );

  const compressBuildFiles = useCallback(
    async (sources: UploadSource[]): Promise<File[]> => {
      const files = sources.filter((source) => source instanceof File);
      if (files.length !== sources.length) {
        throw new ApiError("upload_unavailable", "");
      }
      const { maxImageLongEdge } = await config;
      if (maxImageLongEdge <= 0) {
        return [...files];
      }

      const concurrency = getSafeImageConcurrency();
      return mapConcurrent(files, concurrency, (file) =>
        compressImageFile(file, maxImageLongEdge)
      );
    },
    [config]
  );

  const setClientValidationError = useCallback(
    (message: LocalizedText) => {
      setError(() => message);
      setSuccess(null);
      setIsClientValidationBlocked(true);
    },
    [setError, setIsClientValidationBlocked, setSuccess]
  );

  const clearClientValidationBlock = useCallback(() => {
    setIsClientValidationBlocked(false);
  }, [setIsClientValidationBlocked]);

  const mutation = useMutation({
    mutationFn: async (params: Parameters<typeof buildMutationFn>[0]) => {
      const { directUploads } = await config;
      if (!directUploads) {
        return buildMutationFn(params);
      }
      const queue = uploads.sync(params.files, prepareUpload);
      if (!queue) {
        throw new ApiError("no_images_provided", "");
      }
      return buildMutationFn({ ...params, uploads: await queue.ready() });
    },
    onError: async (caughtError) => {
      clearClientValidationBlock();
      const limits = await config;
      setError(() =>
        getApiErrorMessage(caughtError, {
          defaultMessageKey: "error.buildFailed",
          maxAssetBytes: limits.maxAssetBytes,
          maxImageLongEdge: limits.maxImageLongEdge,
          maxImagePixels: limits.maxImagePixels,
          maxPages: limits.maxPages,
          maxUploadMB: limits.maxUploadMB,
          requestTimeoutMs: limits.requestTimeoutMs,
        })
      );
      setSuccess(null);
    },
    onSuccess: (result) => {
      clearClientValidationBlock();
      if ("url" in result) {
        triggerURLDownload(result.url, result.filename);
      } else {
        triggerDownload(result.blob, result.filename);
      }
      uploads.read()?.reset(false);
      draft.write(getEmptyBuildValues());
      setSuccess(() => localized("build.success"));
      setShouldResetForm(true);
    },
  });

  const [isLanguagePicked, setIsLanguagePicked] = useDraftState(
    "build.isLanguagePicked",
    false
  );

  const form = useForm({
    defaultValues: getEmptyBuildValues(),
    onSubmit: async ({ value }) => {
      const viewport = getBuildViewport(value.viewport);
      if (isSending || !viewport) {
        return;
      }

      await whileRunning(setIsSending, async () => {
        setError(null);
        setSuccess(null);

        const title = value.title.trim();
        const authors = value.authors
          .map((author) => author.value.trim())
          .filter((name) => name.length > 0);

        const { directUploads, supportedLanguages } = await config;
        let files = value.buildFiles;
        if (directUploads) {
          if (files.length === 0) {
            setClientValidationError(localized("error.noImagesProvided"));
            return;
          }
        } else {
          try {
            files = await compressBuildFiles(files);
          } catch {
            setError(() => localized("build.error.compressFailed"));
            return;
          }

          const selectionError = await getBuildClientValidationError(files);
          if (selectionError) {
            setClientValidationError(selectionError);
            return;
          }

          const pixelsError = await getImagePixelsValidationError(
            files.filter((source) => source instanceof File)
          );
          if (pixelsError) {
            setClientValidationError(pixelsError);
            return;
          }
        }

        clearClientValidationBlock();

        await mutation
          .mutateAsync({
            authors,
            cover: value.cover,
            direction: value.direction,
            files,
            language:
              value.language || resolveEpubLanguage(locale, supportedLanguages),
            layout: "pre-paginated",
            spread: value.spread,
            title,
            viewport,
          })
          .catch(() => {
            // The mutation exposes the failure as a localized form error.
          });
      });
    },
  });

  // Restores the draft first, so a reset that waited for this page is saved.
  const draft = useFormDraft("build.values", form);

  useEffect(() => {
    if (!shouldResetForm) {
      return;
    }

    form.reset(getEmptyBuildValues());
    setIsLanguagePicked(false);
    setShouldResetForm(false);
  }, [form, setIsLanguagePicked, setShouldResetForm, shouldResetForm]);

  const buildFilesCount = useStore(
    form.store,
    (s) => s.values.buildFiles.length
  );
  const buildFiles = useStore(form.store, (s) => s.values.buildFiles);

  const syncUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    if (directUploads && !signal.aborted) {
      uploads.sync(draft.read().buildFiles, prepareUpload);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncUploads(controller.signal);
    return () => controller.abort();
  }, [buildFiles, config]);

  const buildCover = useStore(form.store, (s) => s.values.cover);
  const buildDirection = useStore(form.store, (s) => s.values.direction);
  const buildSpread = useStore(form.store, (s) => s.values.spread);
  const buildTitle = useStore(form.store, (s) => s.values.title);
  const viewportValues = useStore(form.store, (s) => s.values.viewport);
  const viewport = getBuildViewport(viewportValues);
  const isSubmitting = useStore(form.store, (s) => s.isSubmitting) || isSending;

  const imagePreviews = useBuildImagePreviews(buildFiles);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isPreviewViewerOpen, setIsPreviewViewerOpen] = useState(false);
  const previewViewerDialogRef = useRef<HTMLDialogElement>(null);
  const viewerReadingDirection = buildDirection === "ltr" ? "ltr" : "rtl";
  const viewerFirstPageSpread = getViewerFirstPageSpread(
    buildCover,
    buildSpread
  );
  const viewerSpreadStartIndex = useMemo(
    () =>
      getSpreadStartIndex({
        firstPageSpread: viewerFirstPageSpread,
        pageCount: imagePreviews.length,
        readingDirection: viewerReadingDirection,
      }),
    [imagePreviews.length, viewerFirstPageSpread, viewerReadingDirection]
  );
  const viewerPages = useMemo(
    () =>
      imagePreviews.map((preview) => ({
        id: preview.id,
        mimeType: preview.mimeType,
        src: preview.url,
        title: preview.name,
      })),
    [imagePreviews]
  );
  const handleOpenPreviewViewer = useCallback(() => {
    setIsPreviewViewerOpen(true);
  }, []);
  const handleClosePreviewViewer = useCallback(() => {
    setIsPreviewViewerOpen(false);
  }, []);

  useEffect(() => {
    const dialog = previewViewerDialogRef.current;
    if (isPreviewViewerOpen && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [isPreviewViewerOpen]);

  const activePreview = useMemo(() => {
    if (activeId === null) {
      return null;
    }

    return imagePreviews.find((preview) => preview.id === activeId) ?? null;
  }, [activeId, imagePreviews]);

  const handleSubmit = useCallback<React.SubmitEventHandler<HTMLFormElement>>(
    (e) => {
      e.preventDefault();
      form.handleSubmit();
    },
    [form]
  );

  const handleAddAuthorField = useCallback(() => {
    const currentAuthors = form.state.values.authors;
    form.setFieldValue("authors", [
      ...currentAuthors,
      createAuthorField(currentAuthors),
    ]);
  }, [form]);

  const handleChangeAuthor = useCallback(
    (authorId: string, value: string) => {
      const currentAuthors = form.state.values.authors;
      form.setFieldValue(
        "authors",
        currentAuthors.map((author) =>
          author.id === authorId ? { ...author, value } : author
        )
      );
    },
    [form]
  );

  const handleRemoveAuthor = useCallback(
    (authorId: string) => {
      const currentAuthors = form.state.values.authors;
      if (currentAuthors.length <= 1) {
        form.setFieldValue("authors", [createAuthorField(currentAuthors)]);
        return;
      }
      form.setFieldValue(
        "authors",
        currentAuthors.filter((author) => author.id !== authorId)
      );
    },
    [form]
  );

  const handleReorderAuthors = useCallback(
    (nextAuthors: SortableTextFieldItem[]) => {
      form.setFieldValue("authors", nextAuthors);
    },
    [form]
  );

  const handleAddBuildFiles = useCallback(
    async (files: File[]) => {
      if (isSubmitting) {
        return;
      }

      const imageFiles = files.filter(
        (file) =>
          file.type.startsWith("image/") ||
          /\.(?<ext>png|jpe?g|gif|webp|avif|bmp|svg)$/iu.test(file.name)
      );
      if (imageFiles.length === 0) {
        setError(() => localized("build.error.selectImages"));
        setSuccess(null);
        return;
      }

      // Another batch, or a language switch, may come while the limits are on
      // the way, so the batch joins the draft as it is then.
      const { maxPages } = await config;
      const values = draft.read();
      const nextFiles = [
        ...values.buildFiles,
        ...imageFiles.toSorted(compareFilesByName),
      ];
      if (maxPages > 0 && nextFiles.length > maxPages) {
        setClientValidationError(
          localized("error.pageLimit.known", { max: maxPages })
        );
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      draft.write({ ...values, buildFiles: nextFiles });
    },
    [
      clearClientValidationBlock,
      config,
      draft,
      isSubmitting,
      setClientValidationError,
      setError,
      setSuccess,
    ]
  );

  const handleCardDropFiles = useCallback(
    async (droppedFiles: readonly File[]) => {
      if (isSubmitting) {
        return;
      }

      const droppedImages = droppedFiles.filter(
        (file) =>
          file.type.startsWith("image/") ||
          /\.(?<ext>png|jpe?g|gif|webp|avif|bmp|svg)$/iu.test(file.name)
      );
      if (droppedImages.length === 0) {
        setClientValidationError(localized("build.dropImages"));
        return;
      }

      // Another batch, or a language switch, may come while the limits are on
      // the way, so the batch joins the draft as it is then.
      const { maxPages } = await config;
      const values = draft.read();
      const nextFiles = [
        ...values.buildFiles,
        ...droppedImages.toSorted(compareFilesByName),
      ];
      if (maxPages > 0 && nextFiles.length > maxPages) {
        setClientValidationError(
          localized("error.pageLimit.known", { max: maxPages })
        );
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      draft.write({ ...values, buildFiles: nextFiles });
    },
    [
      clearClientValidationBlock,
      config,
      draft,
      isSubmitting,
      setClientValidationError,
      setError,
      setSuccess,
    ]
  );

  const { isDragOver: isFormDragOver, dragProps } = useDrop((files) => {
    if (fileInput.current?.disabled === false) {
      return handleCardDropFiles(files);
    }
  }, isSubmitting);

  const handleRemoveImage = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isSubmitting) {
        return;
      }

      const { index } = (e.currentTarget as HTMLButtonElement).dataset;
      const indexNum = Math.trunc(Number(index || "0"));
      setError(null);
      setSuccess(null);
      form.setFieldValue(
        "buildFiles",
        buildFiles.filter((_, fileIndex) => fileIndex !== indexNum)
      );
    },
    [buildFiles, form, isSubmitting, setError, setSuccess]
  );

  const handleRemoveAllImages = useCallback(() => {
    if (isSubmitting) {
      return;
    }

    setError(null);
    setSuccess(null);
    form.setFieldValue("buildFiles", []);
  }, [form, isSubmitting, setError, setSuccess]);

  const handleSortByName = useCallback(() => {
    if (isSubmitting || buildFiles.length === 0) {
      return;
    }

    const sorted = buildFiles.toSorted(compareFilesByName);
    form.setFieldValue("buildFiles", sorted);
  }, [buildFiles, form, isSubmitting]);

  const handleSortByDate = useCallback(() => {
    if (isSubmitting || buildFiles.length === 0) {
      return;
    }

    const sorted = buildFiles.toSorted(compareFilesByLastModified);
    form.setFieldValue("buildFiles", sorted);
  }, [buildFiles, form, isSubmitting]);

  const handleCoverChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      form.setFieldValue("cover", e.target.checked);
    },
    [form]
  );

  const revalidateIfBlocked = useEffectEvent(
    async (nextBuildFiles: UploadSource[], signal: AbortSignal) => {
      if (!isClientValidationBlocked) {
        return;
      }

      const { directUploads } = await config;
      if (directUploads) {
        const message = await getBuildClientValidationError(nextBuildFiles);
        if (!signal.aborted) {
          setIsClientValidationBlocked(Boolean(message));
          setError(() => message);
        }
        return;
      }

      let compressedFiles: File[] = [];
      try {
        compressedFiles = await compressBuildFiles(nextBuildFiles);
      } catch {
        if (!signal.aborted) {
          setError(() => localized("build.error.compressFailed"));
        }
        return;
      }

      if (signal.aborted) {
        return;
      }

      const selectionError =
        await getBuildClientValidationError(compressedFiles);
      if (selectionError) {
        if (!signal.aborted) {
          setError(() => selectionError);
        }
        return;
      }

      const pixelsError = await getImagePixelsValidationError(compressedFiles);
      if (signal.aborted) {
        return;
      }

      if (pixelsError) {
        setError(() => pixelsError);
        return;
      }

      setIsClientValidationBlocked(false);
      setError(null);
    }
  );

  useEffect(() => {
    const controller = new AbortController();
    void revalidateIfBlocked(buildFiles, controller.signal);
    return () => {
      controller.abort();
    };
  }, [buildFiles]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragStart = useCallback(
    ({ active }: DragStartEvent) => {
      if (isSubmitting) {
        return;
      }
      setActiveId(String(active.id));
    },
    [isSubmitting]
  );

  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      setActiveId(null);
      if (isSubmitting || !over || active.id === over.id) {
        return;
      }

      const oldIndex = imagePreviews.findIndex(
        (preview) => preview.id === active.id
      );
      const newIndex = imagePreviews.findIndex(
        (preview) => preview.id === over.id
      );

      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
        return;
      }

      setError(null);
      setSuccess(null);
      form.setFieldValue(
        "buildFiles",
        arrayMove(buildFiles, oldIndex, newIndex)
      );
    },
    [buildFiles, form, imagePreviews, isSubmitting, setError, setSuccess]
  );

  return (
    <Card className="relative min-w-0 space-y-2 p-fluid-sm" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("build.dropOverlay")} />}

      <LimitNotes
        kinds={["requestSize", "pages", "assetSize", "imagePixels", "timeout"]}
        title={t("build.limits.title")}
      />

      <form className="grid gap-4" onSubmit={handleSubmit}>
        <form.Field name="title">
          {(field) => (
            <div className="grid gap-1.5">
              <label className="font-medium" htmlFor={`${fieldId}-title`}>
                {t("build.title")}
              </label>
              <TextInput
                id={`${fieldId}-title`}
                type="text"
                value={field.state.value}
                onValueChange={field.handleChange}
                placeholder="Untitled"
                maxLength={120}
                disabled={isSubmitting}
              />
            </div>
          )}
        </form.Field>

        <form.Field name="authors">
          {(field) => (
            <AddableSortableTextFields
              label={t("build.authors")}
              items={field.state.value}
              addButtonLabel={t("build.addAuthor")}
              inputIdPrefix={`${fieldId}-author`}
              placeholder={t("build.authorPlaceholder")}
              disabled={isSubmitting}
              addDisabled={field.state.value.some(
                (author) => author.value.trim().length === 0
              )}
              onAdd={handleAddAuthorField}
              onChange={handleChangeAuthor}
              onRemove={handleRemoveAuthor}
              onReorder={handleReorderAuthors}
            />
          )}
        </form.Field>

        <div className="grid gap-3 md:grid-cols-3">
          <form.Field name="direction">
            {(field) => (
              <div className="grid gap-1.5">
                <label className="font-medium" htmlFor={`${fieldId}-direction`}>
                  {t("build.direction.label")}
                </label>
                <SelectInput
                  id={`${fieldId}-direction`}
                  value={field.state.value}
                  onValueChange={field.handleChange}
                  disabled={isSubmitting}
                >
                  <option value="rtl">{t("build.direction.rtl")}</option>
                  <option value="ltr">{t("build.direction.ltr")}</option>
                </SelectInput>
              </div>
            )}
          </form.Field>

          <form.Field name="spread">
            {(field) => (
              <div className="grid gap-1.5">
                <label className="font-medium" htmlFor={`${fieldId}-spread`}>
                  {t("build.spread.label")}
                </label>
                <SelectInput
                  id={`${fieldId}-spread`}
                  value={field.state.value}
                  onValueChange={field.handleChange}
                  disabled={isSubmitting}
                >
                  <option value="right">{t("build.spread.right")}</option>
                  <option value="left">{t("build.spread.left")}</option>
                  <option value="center">{t("build.spread.center")}</option>
                </SelectInput>
              </div>
            )}
          </form.Field>

          <form.Field name="language">
            {(field) => (
              <div className="grid gap-1.5">
                <label className="font-medium" htmlFor={`${fieldId}-language`}>
                  {t("build.language")}
                </label>
                <Suspense
                  fallback={<SelectInput disabled id={`${fieldId}-language`} />}
                >
                  <EpubLanguageSelect
                    disabled={isSubmitting}
                    id={`${fieldId}-language`}
                    isPicked={isLanguagePicked}
                    onDefault={(language) =>
                      field.setValue(language, { dontUpdateMeta: true })
                    }
                    onPick={(language) => {
                      setIsLanguagePicked(true);
                      field.handleChange(language);
                    }}
                    value={field.state.value}
                  />
                </Suspense>
              </div>
            )}
          </form.Field>
        </div>

        <form.Field name="viewport">
          {(field) => (
            <BuildViewportControls
              id={`${fieldId}-viewport`}
              value={field.state.value}
              onChange={field.handleChange}
              disabled={isSubmitting}
            />
          )}
        </form.Field>

        <form.Field
          name="buildFiles"
          validators={{
            onSubmit: ({ value }) => {
              if (value.length === 0) {
                return localized("error.noImagesProvided");
              }
            },
            onSubmitAsync: async ({ value }) => {
              const { maxPages } = await config;
              if (maxPages > 0 && value.length > maxPages) {
                return localized("error.pageLimit.known", { max: maxPages });
              }
            },
          }}
        >
          {(field) => (
            <div className="grid gap-1.5 font-medium">
              <label
                id={`${fieldId}-images-label`}
                className="m-0"
                htmlFor={`${fieldId}-images`}
              >
                {t("build.images")}{" "}
                <span className="text-destructive" aria-hidden="true">
                  *
                </span>
                <span className="sr-only">{t("common.required")}</span>
              </label>
              <UploadPicker
                ref={fileInput}
                id={`${fieldId}-images`}
                accept="image/*"
                multiple
                ctaText={t("build.imagePicker.cta")}
                helperText={t("build.imagePicker.helper")}
                aria-labelledby={`${fieldId}-images-label`}
                aria-required="true"
                disabled={isSubmitting}
                onFilesChange={handleAddBuildFiles}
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
          {t("build.selectedCount", { count: buildFilesCount })}
        </p>

        {imagePreviews.length > 0 && (
          <div className="grid gap-3">
            <div className="flex flex-row-reverse flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={isSubmitting}
                onClick={handleOpenPreviewViewer}
              >
                {t("common.openInComicViewer")}
              </Button>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={isSubmitting}
                  onClick={handleRemoveAllImages}
                >
                  {t("build.removeAll")}
                </Button>
                <div className="h-4 w-px bg-border" />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={handleSortByName}
                >
                  {t("build.sortByName")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={handleSortByDate}
                >
                  {t("build.sortByDate")}
                </Button>
              </div>
            </div>
            <p className="m-0 text-xs text-muted-foreground">
              {t("build.dragHint")}
            </p>

            <Suspense
              fallback={<div className="h-32 rounded-control bg-muted" />}
            >
              <SortableImagePreviewList
                sensors={sensors}
                cover={buildCover}
                direction={buildDirection}
                viewport={viewport}
                imagePreviews={imagePreviews}
                activePreview={activePreview}
                isSubmitting={isSubmitting}
                uploads={uploads.queue}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onRemoveImage={handleRemoveImage}
              />
            </Suspense>
          </div>
        )}

        <form.Field name="cover">
          {(field) => (
            <label
              className="inline-flex items-center gap-2 font-medium select-none"
              htmlFor={`${fieldId}-cover`}
            >
              <input
                id={`${fieldId}-cover`}
                type="checkbox"
                checked={field.state.value}
                onChange={handleCoverChange}
                disabled={isSubmitting}
                className="size-4 rounded-control border-input accent-primary"
              />
              {t("build.cover")}
            </label>
          )}
        </form.Field>

        <UploadStatus
          queue={uploads.queue}
          disabled={isSubmitting}
          showError={false}
        />
        <DiscardUploads
          queue={uploads.queue}
          disabled={isSubmitting}
          onDiscard={() => {
            uploads.read()?.discardAll();
            draft.write(getEmptyBuildValues());
            setIsLanguagePicked(false);
            setError(null);
            setSuccess(null);
            clearClientValidationBlock();
            if (fileInput.current) {
              fileInput.current.value = "";
            }
          }}
        />
        <Button
          size="lg"
          type="submit"
          disabled={isSubmitting || isClientValidationBlocked || !viewport}
        >
          {isSubmitting && (
            <span
              aria-hidden="true"
              className="size-4 animate-spin rounded-full border-2 border-primary-foreground/35 border-t-primary-foreground"
            />
          )}
          <span>{t(isSubmitting ? "build.submitting" : "build.submit")}</span>
        </Button>
      </form>

      {isPreviewViewerOpen && (
        <ComicViewerDialog
          dialogRef={previewViewerDialogRef}
          onClose={handleClosePreviewViewer}
          pages={viewerPages}
          readingDirection={viewerReadingDirection}
          spreadStartIndex={viewerSpreadStartIndex}
          title={buildTitle.trim() || "Untitled"}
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
