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
  useRef,
  useState,
} from "react";

import {
  ConversionControls,
  ConversionSubmit,
} from "#components/editor/conversion-controls";
import { UploadPicker } from "#components/editor/upload-picker";
import { DiscardUploads, UploadErrors } from "#components/editor/upload-status";
import {
  compareFilesByLastModified,
  compareFilesByName,
  createBuildAsset,
  createBuildBlank,
  getBuildBlankPages,
  isBuildAsset,
  isBuildImageFile,
  validateSelectedBuildFiles,
} from "#lib/build";
import type {
  BuildEntry,
  BuildImageOptions,
  BuildSplitPolicy,
} from "#lib/build";
import {
  chapterTitlesFit,
  getChapterEntries,
  getChapterRows,
  maxChapters,
} from "#lib/build-chapters";
import { applyBuildPresetLimits } from "#lib/build-presets";
import { getBuildImageQuality } from "#lib/build-quality";
import { buildSettingsSchema } from "#lib/build-settings";
import { formatLanguageName, formatSizeLabel } from "#lib/format";
import {
  useAppConfig,
  useAppConfigPromise,
  useAppIntl,
  useDrop,
} from "#lib/hooks";
import { localized, resolveEpubLanguage } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import { ApiError, buildMutationFn, getApiErrorMessage } from "#lib/mutations";
import type { UploadSource } from "#lib/uploads";
import { triggerDownload, triggerURLDownload } from "#lib/utils";

import {
  useDraftState,
  useDrafts,
  useDraftUploads,
  useFormDraft,
  useSelectionOrder,
  whileRunning,
} from "../editor/editor-state";
import { AddableSortableTextFields } from "../ui/addable-sortable-text-fields";
import type { SortableTextFieldItem } from "../ui/addable-sortable-text-fields";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropOverlay } from "../ui/drop-overlay";
import { SelectInput } from "../ui/select-input";
import { TextInput } from "../ui/text-input";
import { BuildChapterControls } from "./build-chapter-controls";
import { applyBuildImport, getEmptyBuildValues } from "./build-draft";
import type { BuildImport } from "./build-draft";
import {
  BuildImportNotice,
  BuildMetadataControls,
  getBuildMetadata,
} from "./build-metadata-controls";
import { BuildPresetControls } from "./build-preset-controls";
import {
  BuildProfileControls,
  BuildProfileFindings,
} from "./build-profile-controls";
import type { BuildProfileResult } from "./build-profile-controls";
import { BuildQualityControls } from "./build-quality-controls";
import { BuildResultDownload, useBuildResult } from "./build-result-download";
import {
  BuildViewportControls,
  getBuildViewport,
} from "./build-viewport-controls";
import { SortableImagePreviewList } from "./sortable-image-preview-list";
import { useBuildImagePreviews } from "./use-build-image-previews";

const uploadFile = (file: File) => Promise.resolve(file);

const openDetails = (details: HTMLDetailsElement | null) => {
  if (details) {
    details.open = true;
  }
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
      {value && !supportedLanguages.includes(value) && (
        <option value={value}>{value}</option>
      )}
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
  // A language switch mounts the form again while a request may be running.
  const [isSending, setIsSending] = useDraftState("build.isSending", false);
  const [success, setSuccess] = useDraftState<LocalizedText | null>(
    "build.success",
    null
  );

  const [profileResult, setProfileResult] =
    useDraftState<BuildProfileResult | null>("build.profileResult", null);

  const { recordOutput, clearOutput } = useBuildResult();
  const config = useAppConfigPromise();
  const uploads = useDraftUploads("build");

  const getBuildClientValidationError = useCallback(
    async (entries: BuildEntry[]): Promise<LocalizedText | null> => {
      const files = entries.filter(isBuildAsset).map(({ file }) => file);
      if (files.length === 0) {
        return localized("error.noImagesProvided");
      }

      const { maxAssetBytes, maxPages, maxUploadMB } = await config;
      if (maxPages > 0 && entries.length > maxPages) {
        return localized("error.pageLimit.known", { max: maxPages });
      }
      return validateSelectedBuildFiles(files, {
        maxAssetBytes,
        maxPages,
        maxUploadMB,
      });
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
      const queue = uploads.sync(params.files, uploadFile);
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
    onSuccess: (result, { profile }) => {
      clearClientValidationBlock();
      if (profile) {
        setProfileResult({ requested: profile, report: result.profileReport });
      }
      if ("url" in result) {
        triggerURLDownload(result.url, result.filename);
        recordOutput(result);
      } else {
        triggerDownload(result.blob, result.filename);
      }
      const size = "blob" in result ? result.blob.size : result.size;
      const message: LocalizedText = ({ format, t: translate }) =>
        translate("build.success", { size: formatSizeLabel(format, size) });
      setSuccess(() => message);
    },
  });

  const [isLanguagePicked, setIsLanguagePicked] = useDraftState(
    "build.isLanguagePicked",
    false
  );

  const [buildImport, setBuildImport] = useDraftState<BuildImport | null>(
    "build.import",
    null
  );
  const metadataDetails = useRef<HTMLDetailsElement>(null);
  const settingsDetails = useRef<HTMLDetailsElement>(null);

  const form = useForm({
    defaultValues: getEmptyBuildValues(),
    onSubmit: async ({ value }) => {
      const viewport =
        value.layout === "reflowable"
          ? { mode: "original" as const }
          : getBuildViewport(value.viewport);
      if (isSending || !viewport) {
        return;
      }

      await whileRunning(setIsSending, async () => {
        setError(null);
        setSuccess(null);
        setProfileResult(null);

        const title = value.title.trim();
        const authors = value.authors
          .map((author) => author.value.trim())
          .filter((name) => name.length > 0);

        if (
          value.metadata.reuseIdentifier &&
          !value.metadata.identifier?.trim()
        ) {
          openDetails(metadataDetails.current);
          setError(() => localized("build.metadata.identifierRequired"));
          return;
        }
        const metadata = getBuildMetadata(value.metadata, value.authors);
        const assets = value.buildAssets.filter(isBuildAsset);
        const chapters = getChapterEntries(
          getChapterRows(value.chapters, assets)
        );
        if (chapters.length > maxChapters || !chapterTitlesFit(chapters)) {
          setError(() => localized("build.chapters.invalid"));
          return;
        }
        const coverIndex = assets.findIndex(
          ({ id }) => id === value.coverAssetId
        );
        const cover = value.cover && (!value.coverAssetId || coverIndex !== -1);
        const limits = await config;
        const quality = getBuildImageQuality(value.imageQuality, limits);
        if (!quality) {
          openDetails(settingsDetails.current);
          setError(() => localized("build.imageQuality.invalid"));
          return;
        }

        const files = assets.map(({ file }) => file);
        const selectionError = await getBuildClientValidationError(
          value.buildAssets
        );
        if (selectionError) {
          setClientValidationError(selectionError);
          return;
        }

        clearClientValidationBlock();

        const imageOptions = assets.map(({ options }) => options);
        const blankPages = getBuildBlankPages(value.buildAssets);
        await mutation
          .mutateAsync({
            authors,
            ...(blankPages.length > 0 && { blankPages }),
            ...(chapters.length > 0 && { chapters }),
            cover,
            ...(cover && coverIndex !== -1 && { cover_index: coverIndex }),
            ...(metadata && { metadata }),
            direction: value.direction,
            files,
            ...(imageOptions.some(
              ({ split, placement, rotation, background }) =>
                rotation ||
                background ||
                (split && split !== "auto") ||
                (placement && placement !== "auto")
            ) && { imageOptions }),
            language:
              value.language ||
              resolveEpubLanguage(locale, limits.supportedLanguages),
            layout: value.layout,
            ...(value.profile !== "none" && { profile: value.profile }),
            quality,
            spread: value.spread,
            ...(value.splitPolicy !== "auto" && {
              splitPolicy: value.splitPolicy,
            }),
            title,
            ...(value.layout === "pre-paginated" && { viewport }),
          })
          .catch(() => {
            // The mutation exposes the failure as a localized form error.
          });
      });
    },
  });

  const draft = useFormDraft("build.values", form);
  const drafts = useDrafts();
  const choosePreset = useSelectionOrder("build.presetApplication");

  const buildAssets = useStore(form.store, (s) => s.values.buildAssets);

  const syncUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    if (directUploads && !signal.aborted) {
      uploads.sync(
        draft
          .read()
          .buildAssets.filter(isBuildAsset)
          .map(({ file }) => file),
        uploadFile
      );
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncUploads(controller.signal);
    return () => controller.abort();
  }, [buildAssets, config]);

  const coverEnabled = useStore(form.store, (s) => s.values.cover);
  const coverAssetId = useStore(form.store, (s) => s.values.coverAssetId);
  const imageAssets = buildAssets.filter(isBuildAsset);
  const coverEntryId = coverAssetId || imageAssets[0]?.id;
  const coverIndex = buildAssets.findIndex(
    (entry) => isBuildAsset(entry) && entry.id === coverEntryId
  );
  const buildCover = coverEnabled && (!coverAssetId || coverIndex !== -1);
  const layout = useStore(form.store, (s) => s.values.layout);
  const buildAuthors = useStore(form.store, (s) => s.values.authors);
  const buildDirection = useStore(form.store, (s) => s.values.direction);
  const buildSpread = useStore(form.store, (s) => s.values.spread);
  const splitPolicy = useStore(form.store, (s) => s.values.splitPolicy);
  const buildTitle = useStore(form.store, (s) => s.values.title);
  const qualityValues = useStore(form.store, (s) => s.values.imageQuality);
  const viewportValues = useStore(form.store, (s) => s.values.viewport);
  const viewport =
    layout === "reflowable"
      ? { mode: "original" as const }
      : getBuildViewport(viewportValues);
  const isSubmitting = useStore(form.store, (s) => s.isSubmitting) || isSending;

  const imagePreviews = useBuildImagePreviews(buildAssets);
  const [activeId, setActiveId] = useState<string | null>(null);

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

      const imageFiles = files.filter(isBuildImageFile);
      if (imageFiles.length === 0) {
        setError(() => localized("build.error.selectImages"));
        setSuccess(null);
        return;
      }

      // Another batch, or a language switch, may come while the limits are on
      // the way, so the batch joins the draft as it is then.
      const { maxPages } = await config;
      const values = draft.read();
      const nextAssets = [
        ...values.buildAssets,
        ...imageFiles.toSorted(compareFilesByName).map(createBuildAsset),
      ];
      if (maxPages > 0 && nextAssets.length > maxPages) {
        setClientValidationError(
          localized("error.pageLimit.known", { max: maxPages })
        );
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      draft.write({ ...values, buildAssets: nextAssets });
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

      const droppedImages = droppedFiles.filter(isBuildImageFile);
      if (droppedImages.length === 0) {
        setClientValidationError(localized("build.dropImages"));
        return;
      }

      // Another batch, or a language switch, may come while the limits are on
      // the way, so the batch joins the draft as it is then.
      const { maxPages } = await config;
      const values = draft.read();
      const nextAssets = [
        ...values.buildAssets,
        ...droppedImages.toSorted(compareFilesByName).map(createBuildAsset),
      ];
      if (maxPages > 0 && nextAssets.length > maxPages) {
        setClientValidationError(
          localized("error.pageLimit.known", { max: maxPages })
        );
        return;
      }

      clearClientValidationBlock();
      setError(null);
      setSuccess(null);
      draft.write({ ...values, buildAssets: nextAssets });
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

  const handleRemoveImage = (id: string) => {
    setError(null);
    setSuccess(null);
    const values = draft.read();
    const assets = values.buildAssets.filter((asset) => asset.id !== id);
    draft.write({
      ...values,
      buildAssets: assets,
      chapters: getChapterRows(
        values.chapters,
        assets.filter(isBuildAsset),
        true
      ),
    });
  };

  const handleReplaceImage = (id: string, file: File) => {
    if (!isBuildImageFile(file)) {
      setError(() => localized("build.error.selectImages"));
      setSuccess(null);
      return;
    }
    setError(null);
    setSuccess(null);
    form.setFieldValue("buildAssets", (assets) =>
      assets.map((asset) =>
        asset.id === id && isBuildAsset(asset) ? { ...asset, file } : asset
      )
    );
  };

  const handleImageOptions = (id: string, options: BuildImageOptions) => {
    setError(null);
    setSuccess(null);
    form.setFieldValue("buildAssets", (assets) =>
      assets.map((asset) =>
        asset.id === id
          ? { ...asset, options: { ...asset.options, ...options } }
          : asset
      )
    );
  };

  const handleRemoveAllImages = () => {
    setError(null);
    setSuccess(null);
    draft.write({ ...draft.read(), buildAssets: [], chapters: [] });
  };

  const handleInsertBlank = async (afterId: string) => {
    const { maxPages } = await config;
    const values = draft.read();
    const index = values.buildAssets.findIndex(({ id }) => id === afterId);
    if (isSubmitting || index === -1) {
      return;
    }
    if (maxPages > 0 && values.buildAssets.length >= maxPages) {
      setError(() => localized("error.pageLimit.known", { max: maxPages }));
      setSuccess(null);
      return;
    }
    setError(null);
    setSuccess(null);
    draft.write({
      ...values,
      buildAssets: values.buildAssets.toSpliced(
        index + 1,
        0,
        createBuildBlank()
      ),
    });
  };

  const sortImages = (
    compare: (a: UploadSource, b: UploadSource) => number
  ) => {
    form.setFieldValue("buildAssets", (entries) => {
      const sorted = entries
        .filter(isBuildAsset)
        .toSorted((a, b) => compare(a.file, b.file))
        .values();
      return entries.map((entry) =>
        isBuildAsset(entry) ? (sorted.next().value ?? entry) : entry
      );
    });
  };

  const handleCoverChange: React.ChangeEventHandler<HTMLInputElement> = (
    event
  ) => {
    const current = draft.read();
    draft.write({
      ...current,
      cover: event.target.checked,
      coverAssetId:
        event.target.checked && coverIndex === -1 ? "" : current.coverAssetId,
    });
  };

  const revalidateIfBlocked = useEffectEvent(
    async (entries: BuildEntry[], signal: AbortSignal) => {
      if (!isClientValidationBlocked) {
        return;
      }

      const message = await getBuildClientValidationError(entries);
      if (!signal.aborted) {
        setIsClientValidationBlocked(Boolean(message));
        setError(() => message);
      }
    }
  );

  useEffect(() => {
    const controller = new AbortController();
    void revalidateIfBlocked(buildAssets, controller.signal);
    return () => {
      controller.abort();
    };
  }, [buildAssets]);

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

      const oldIndex = buildAssets.findIndex((asset) => asset.id === active.id);
      const newIndex = buildAssets.findIndex((asset) => asset.id === over.id);

      if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
        return;
      }

      setError(null);
      setSuccess(null);
      form.setFieldValue(
        "buildAssets",
        arrayMove(buildAssets, oldIndex, newIndex)
      );
    },
    [buildAssets, form, isSubmitting, setError, setSuccess]
  );

  return (
    <Card className="relative grid min-w-0 gap-4 p-fluid-sm" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("build.dropOverlay")} />}

      <UploadErrors
        queue={uploads.queue}
        disabled={isSubmitting}
        showError={false}
      />

      <form className="grid gap-4" onSubmit={handleSubmit}>
        {buildImport && (
          <BuildImportNotice
            source={buildImport}
            disabled={isSubmitting}
            onApply={() => {
              setIsLanguagePicked(!!buildImport.metadata.language);
              draft.write(applyBuildImport(draft.read(), buildImport));
              setBuildImport(null);
              setError(null);
              setSuccess(null);
              openDetails(metadataDetails.current);
            }}
            onKeep={() => setBuildImport(null)}
          />
        )}

        <ConversionControls
          picker={
            <form.Field
              name="buildAssets"
              validators={{
                onSubmit: ({ value }) => {
                  if (!value.some(isBuildAsset)) {
                    return localized("error.noImagesProvided");
                  }
                },
                onSubmitAsync: async ({ value }) => {
                  const { maxPages } = await config;
                  if (maxPages > 0 && value.length > maxPages) {
                    return localized("error.pageLimit.known", {
                      max: maxPages,
                    });
                  }
                },
              }}
            >
              {(field) => (
                <UploadPicker
                  ref={fileInput}
                  error={field.state.meta.errors[0]?.(intl)}
                  id={`${fieldId}-images`}
                  accept="image/*"
                  multiple
                  ctaText={t("build.imagePicker.cta")}
                  label={t("build.images")}
                  hasSelection={buildAssets.length > 0}
                  help={
                    <>
                      <p className="m-0">{t("build.imagePicker.helper")}</p>
                      {buildAssets.length > 0 && (
                        <p className="m-0">{t("build.dragHint")}</p>
                      )}
                    </>
                  }
                  limitKinds={[
                    "requestSize",
                    "pages",
                    "assetSize",
                    "imagePixels",
                    "imageLongEdge",
                    "timeout",
                  ]}
                  limitTitle={t("build.limits.title")}
                  selected={t("build.selectedCount", {
                    count: imageAssets.length,
                  })}
                  disabled={isSubmitting}
                  onFilesChange={handleAddBuildFiles}
                />
              )}
            </form.Field>
          }
          actions={
            <>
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
              <form.Field name="direction">
                {(field) => (
                  <div className="grid gap-1.5">
                    <label
                      className="font-medium"
                      htmlFor={`${fieldId}-direction`}
                    >
                      {t("build.direction.label")}
                    </label>
                    <SelectInput
                      id={`${fieldId}-direction`}
                      value={field.state.value}
                      onValueChange={(value) => {
                        if (value === "ltr" || value === "rtl") {
                          field.handleChange(value);
                        }
                      }}
                      disabled={isSubmitting}
                    >
                      <option value="rtl">{t("build.direction.rtl")}</option>
                      <option value="ltr">{t("build.direction.ltr")}</option>
                    </SelectInput>
                  </div>
                )}
              </form.Field>
              <ConversionSubmit
                pending={isSubmitting}
                disabled={
                  isSubmitting || isClientValidationBlocked || !viewport
                }
              >
                {t(isSubmitting ? "build.submitting" : "build.submit")}
              </ConversionSubmit>
              <p className="m-0 text-sm text-destructive" hidden={!!viewport}>
                {t("build.viewport.invalidDimensions")}
              </p>
              <BuildResultDownload queue={uploads.queue} />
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
          {buildAssets.length > 0 && (
            <div className="grid gap-3">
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
                  onClick={() => sortImages(compareFilesByName)}
                >
                  {t("build.sortByName")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => sortImages(compareFilesByLastModified)}
                >
                  {t("build.sortByDate")}
                </Button>
              </div>
              <Suspense
                fallback={<div className="h-32 rounded-control bg-muted" />}
              >
                <SortableImagePreviewList
                  sensors={sensors}
                  settings={{
                    cover: buildCover,
                    coverIndex,
                    direction: buildDirection,
                    spread: buildSpread,
                    splitPolicy,
                  }}
                  title={buildTitle.trim() || "Untitled"}
                  viewport={viewport}
                  qualityValues={qualityValues}
                  imagePreviews={imagePreviews}
                  entries={buildAssets}
                  activeId={activeId}
                  isSubmitting={isSubmitting}
                  uploads={uploads.queue}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onRemoveImage={handleRemoveImage}
                  onReplaceImage={handleReplaceImage}
                  onImageOptions={handleImageOptions}
                  onInsertBlank={handleInsertBlank}
                />
              </Suspense>

              <label
                className="inline-flex items-center gap-2 font-medium select-none"
                htmlFor={`${fieldId}-cover`}
              >
                <input
                  id={`${fieldId}-cover`}
                  type="checkbox"
                  checked={buildCover}
                  onChange={handleCoverChange}
                  disabled={isSubmitting}
                  className="size-4 rounded-control border-input accent-primary"
                />
                {t("build.cover")}
              </label>
              {buildCover && imageAssets.length > 1 && (
                <form.Field name="coverAssetId">
                  {(field) => (
                    <label className="grid gap-1.5 font-medium">
                      {t("build.metadata.coverImage")}
                      <SelectInput
                        value={field.state.value}
                        onValueChange={field.handleChange}
                        disabled={isSubmitting}
                      >
                        <option value="">
                          {t("build.metadata.firstImage")}
                        </option>
                        {imageAssets.map(({ id, file }, index) => (
                          <option key={id} value={id}>
                            {index + 1}. {file.name}
                          </option>
                        ))}
                      </SelectInput>
                    </label>
                  )}
                </form.Field>
              )}
            </div>
          )}
          <DiscardUploads
            queue={uploads.queue}
            disabled={isSubmitting}
            onDiscard={() => {
              uploads.read()?.discardAll();
              draft.write(getEmptyBuildValues());
              setBuildImport(null);
              clearOutput();
              setProfileResult(null);
              setIsLanguagePicked(false);
              setError(null);
              setSuccess(null);
              clearClientValidationBlock();
              if (fileInput.current) {
                fileInput.current.value = "";
              }
            }}
          />
        </ConversionControls>

        <BuildProfileFindings result={profileResult} />

        <details
          ref={settingsDetails}
          className="rounded-control border border-border px-3 py-2"
        >
          <summary className="cursor-pointer font-medium">
            {t("build.settings")}
          </summary>
          <div className="mt-3 grid gap-4">
            <div className="grid items-start gap-3 md:grid-cols-3">
              <form.Field name="layout">
                {(field) => (
                  <label className="grid gap-1.5 font-medium">
                    {t("build.layout.label")}
                    <SelectInput
                      value={field.state.value}
                      onValueChange={(next) => {
                        if (next === "pre-paginated" || next === "reflowable") {
                          field.handleChange(next);
                        }
                      }}
                      disabled={isSubmitting}
                    >
                      <option value="pre-paginated">
                        {t("build.layout.fixed")}
                      </option>
                      <option value="reflowable">
                        {t("build.layout.reflowable")}
                      </option>
                    </SelectInput>
                  </label>
                )}
              </form.Field>
              <form.Field name="spread">
                {(field) => (
                  <div className="grid gap-1.5">
                    <label
                      className="font-medium"
                      htmlFor={`${fieldId}-spread`}
                    >
                      {t("build.spread.label")}
                    </label>
                    <SelectInput
                      id={`${fieldId}-spread`}
                      value={field.state.value}
                      onValueChange={(value) => {
                        if (
                          value === "left" ||
                          value === "right" ||
                          value === "center"
                        ) {
                          field.handleChange(value);
                        }
                      }}
                      disabled={isSubmitting}
                    >
                      <option value="right">{t("build.spread.right")}</option>
                      <option value="left">{t("build.spread.left")}</option>
                      <option value="center">{t("build.spread.center")}</option>
                    </SelectInput>
                  </div>
                )}
              </form.Field>
              <form.Field name="splitPolicy">
                {(field) => (
                  <div className="grid gap-1.5">
                    <label
                      className="font-medium"
                      htmlFor={`${fieldId}-split-policy`}
                    >
                      {t("build.imageOptions.policy")}
                    </label>
                    <SelectInput
                      id={`${fieldId}-split-policy`}
                      value={field.state.value}
                      onValueChange={(value) =>
                        field.handleChange(value as BuildSplitPolicy)
                      }
                      disabled={isSubmitting}
                    >
                      <option value="auto">
                        {t("build.imageOptions.splitLandscape")}
                      </option>
                      <option value="keep">
                        {t("build.imageOptions.keep")}
                      </option>
                    </SelectInput>
                  </div>
                )}
              </form.Field>
            </div>
            <div className="grid items-start gap-4 md:grid-cols-2">
              {layout === "pre-paginated" && (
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
              )}
              <div className="grid gap-4">
                <form.Field name="profile">
                  {(field) => (
                    <BuildProfileControls
                      id={`${fieldId}-profile`}
                      value={field.state.value}
                      onChange={field.handleChange}
                      onApplyJPEG={() =>
                        form.setFieldValue("imageQuality", {
                          format: "jpeg",
                          jpegQuality: null,
                          longEdge: null,
                          preset: "standard",
                        })
                      }
                      disabled={isSubmitting}
                    />
                  )}
                </form.Field>
                <form.Field name="imageQuality">
                  {(field) => (
                    <BuildQualityControls
                      id={`${fieldId}-quality`}
                      value={field.state.value}
                      onChange={(value) => {
                        setError(null);
                        field.handleChange(value);
                      }}
                      disabled={isSubmitting}
                    />
                  )}
                </form.Field>
              </div>
            </div>
          </div>
        </details>

        <details
          ref={metadataDetails}
          className="rounded-control border border-border px-3 py-2"
        >
          <summary className="cursor-pointer font-medium">
            {t("build.metadata.label")}
          </summary>
          <div className="mt-3 grid items-start gap-4 md:grid-cols-2">
            <form.Field name="authors">
              {(field) => (
                <AddableSortableTextFields
                  label={t("build.authors")}
                  items={field.state.value}
                  addButtonLabel={t("build.addAuthor")}
                  inputIdPrefix={`${fieldId}-author`}
                  placeholder={t("build.authorPlaceholder")}
                  disabled={isSubmitting}
                  addDisabled={
                    field.state.value.length >= 16 ||
                    field.state.value.some(
                      (author) => author.value.trim().length === 0
                    )
                  }
                  onAdd={handleAddAuthorField}
                  onChange={handleChangeAuthor}
                  onRemove={handleRemoveAuthor}
                  onReorder={handleReorderAuthors}
                />
              )}
            </form.Field>
            <form.Field name="language">
              {(field) => (
                <div className="grid gap-1.5">
                  <label
                    className="font-medium"
                    htmlFor={`${fieldId}-language`}
                  >
                    {t("build.language")}
                  </label>
                  <Suspense
                    fallback={
                      <SelectInput disabled id={`${fieldId}-language`} />
                    }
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
          <p className="mt-2 text-sm text-muted-foreground">
            {t("build.metadata.rebuildLimits")}
          </p>
          <form.Field name="metadata">
            {(field) => (
              <BuildMetadataControls
                authors={buildAuthors}
                disabled={isSubmitting}
                value={field.state.value}
                onChange={field.handleChange}
                onAuthorSortKey={(id, fileAs) =>
                  form.setFieldValue("authors", (authors) =>
                    authors.map((author) =>
                      author.id === id ? { ...author, fileAs } : author
                    )
                  )
                }
              />
            )}
          </form.Field>
        </details>

        <form.Field name="chapters">
          {(field) => (
            <BuildChapterControls
              assets={imageAssets}
              disabled={isSubmitting}
              markers={field.state.value}
              onChange={field.handleChange}
            />
          )}
        </form.Field>
      </form>

      <BuildPresetControls
        disabled={isSubmitting}
        readSettings={draft.read}
        onApply={async (preset) => {
          const before = draft.read();
          const isLatest = choosePreset();
          const limits = await config;
          const current = draft.read();
          if (
            !isLatest() ||
            form.state.isSubmitting ||
            drafts.get("build.isSending") ||
            buildSettingsSchema
              .keyof()
              .options.some((key) => before[key] !== current[key])
          ) {
            return "applyInterrupted";
          }

          const { adjusted, settings } = applyBuildPresetLimits(preset, limits);
          draft.write({ ...current, ...settings });
          return adjusted ? "adjusted" : "applied";
        }}
      />
    </Card>
  );
};
