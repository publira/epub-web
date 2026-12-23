"use client";

import { PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { Trash2 } from "lucide-react";
import {
  Suspense,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";

import { useConversionFeedback } from "#components/editor/conversion-feedback";
import {
  DiscardUploads,
  UploadFeedback,
} from "#components/editor/upload-status";
import { useConversionInput } from "#components/editor/use-conversion-input";
import { useClientLocale } from "#components/i18n/client-messages";
import {
  compareBuildAssetsByName,
  compareFilesByLastModified,
  compareFilesByName,
  createBuildAsset,
  createBuildBlank,
  isBuildAsset,
  isBuildImageFile,
  validateBuildEntries,
} from "#lib/build";
import type {
  BuildAsset,
  BuildEntry,
  BuildImageOptions,
  BuildSplitPolicy,
} from "#lib/build";
import {
  chapterTitlesFit,
  getChapterEntries,
  getChapterRows,
  getChapterTitles,
  maxChapters,
} from "#lib/build-chapters";
import { applyBuildImport, getEmptyBuildValues } from "#lib/build-draft";
import type { BuildImport, BuildValues } from "#lib/build-draft";
import {
  needsBuildFileImport,
  readDroppedSelection,
} from "#lib/build-file-import";
import type { BuildSelection } from "#lib/build-file-import";
import { getBuildPayload } from "#lib/build-payload";
import { applyBuildPresetLimits } from "#lib/build-presets";
import { getBuildImageQuality } from "#lib/build-quality";
import {
  buildOutputFormatNames,
  buildSettingsSchema,
  hasFixedLayout,
} from "#lib/build-settings";
import type { BuildOutputFormat } from "#lib/build-settings";
import { formatLanguageName, formatSizeLabel } from "#lib/format";
import {
  useAppConfig,
  useAppConfigPromise,
  useAppIntl,
  useDrop,
} from "#lib/hooks";
import { localized, resolveEpubLanguage } from "#lib/i18n";
import type { LocalizedText } from "#lib/i18n";
import { buildMutationFn } from "#lib/mutations";
import { triggerDownload, triggerURLDownload } from "#lib/utils";

import {
  useDraftState,
  useDrafts,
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
import { SortableKeyboardSensor } from "../ui/sortable-keyboard-sensor";
import { TextInput } from "../ui/text-input";
import { BuildActions, useBuildAttempts } from "./build-actions";
import { BuildChapterControls } from "./build-chapter-controls";
import { BuildFilePicker } from "./build-file-picker";
import {
  BuildImportNotice,
  BuildMetadataControls,
} from "./build-metadata-controls";
import { BuildOutputFormatControl } from "./build-output-format-control";
import { BuildPresetControls } from "./build-preset-controls";
import { BuildProfileControls } from "./build-profile-controls";
import type { BuildProfileResult } from "./build-profile-controls";
import { BuildQualityControls } from "./build-quality-controls";
import { useBuildResult } from "./build-result-download";
import {
  BuildViewportControls,
  getOutputViewport,
} from "./build-viewport-controls";
import { PageNavigator } from "./page-navigator";
import { ShowPageButton } from "./show-page-button";
import { SortableImagePreviewList } from "./sortable-image-preview-list";
import { useBuildFileImport } from "./use-build-file-import";
import { useBuildPagePlan } from "./use-build-page-plan";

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
  const locale = useClientLocale();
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
          {formatLanguageName(locale, code)}
        </option>
      ))}
    </SelectInput>
  );
};

/**
 * Controls that a CBZ, which holds the page images alone, has no use for. The
 * form keeps their values until EPUB is chosen again.
 */
const EpubOnly = ({
  children,
  format,
}: {
  children: ReactNode;
  format: BuildOutputFormat;
}) => format === "epub" && children;

interface BuildRequest {
  params: Parameters<typeof buildMutationFn>[0];
  /** The draft the request was made from. */
  values: BuildValues;
}

export const BuildForm = () => {
  const fieldId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const intl = useAppIntl();
  const { locale, t } = intl;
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
  } = useConversionFeedback("build");
  // A language switch mounts the form again while a request may be running.
  const [isSending, setIsSending] = useDraftState("build.isSending", false);

  const [profileResult, setProfileResult] =
    useDraftState<BuildProfileResult | null>("build.profileResult", null);

  const { recordOutput, clearOutput } = useBuildResult();
  const { setFailure, setGenerated } = useBuildAttempts();
  const config = useAppConfigPromise();
  const { queue, readQueue, syncUploads, prepareUploads } =
    useConversionInput("build");
  const { cancelImport, importFiles, isImporting } = useBuildFileImport();

  const getBuildClientValidationError = async (
    entries: BuildEntry[]
  ): Promise<LocalizedText | null> => {
    if (!entries.some(isBuildAsset)) {
      return localized("error.noImagesProvided");
    }
    return validateBuildEntries(entries, await config);
  };

  const setClientValidationError = (message: LocalizedText) => {
    setValidationError(message);
    setSuccess(null);
  };

  const clearClientValidationBlock = () => {
    setIsClientValidationBlocked(false);
  };

  const mutation = useMutation({
    mutationFn: async ({ params }: BuildRequest) => {
      const uploads = await prepareUploads(params.files);
      return buildMutationFn(uploads ? { ...params, uploads } : params);
    },
    onError: async (caughtError, { values }) => {
      clearClientValidationBlock();
      setFailure({ message: await reportError(caughtError), values });
      setSuccess(null);
    },
    onSuccess: (result, { params: { profile }, values }) => {
      const format = buildOutputFormatNames[values.outputFormat];
      clearClientValidationBlock();
      setGenerated(values);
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
      const message: LocalizedText = ({
        locale: messageLocale,
        t: translate,
      }) =>
        translate("build.success", {
          format,
          size: formatSizeLabel(messageLocale, size),
        });
      setSuccess(message);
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
      const isEPUB = value.outputFormat === "epub";
      const viewport = getOutputViewport(value);
      if (isSending || isImporting || !viewport) {
        return;
      }

      await whileRunning(setIsSending, async () => {
        clearMessages();
        setProfileResult(null);

        if (
          isEPUB &&
          value.metadata.reuseIdentifier &&
          !value.metadata.identifier?.trim()
        ) {
          openDetails(metadataDetails.current);
          setError(localized("build.metadata.identifierRequired"));
          return;
        }
        const assets = value.buildAssets.filter(isBuildAsset);
        const chapters = getChapterEntries(
          getChapterRows(value.chapters, assets)
        );
        if (
          isEPUB &&
          (chapters.length > maxChapters || !chapterTitlesFit(chapters))
        ) {
          setError(localized("build.chapters.invalid"));
          return;
        }
        const limits = await config;
        const quality = getBuildImageQuality(value.imageQuality, limits);
        if (!quality) {
          openDetails(settingsDetails.current);
          setError(localized("build.imageQuality.invalid"));
          return;
        }

        const selectionError = await getBuildClientValidationError(
          value.buildAssets
        );
        if (selectionError) {
          setClientValidationError(selectionError);
          return;
        }

        clearClientValidationBlock();

        await mutation
          .mutateAsync({
            params: getBuildPayload(value, {
              chapters,
              locale,
              quality,
              supportedLanguages: limits.supportedLanguages,
              viewport,
            }),
            values: value,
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

  const formValues = useStore(form.store, (s) => s.values);
  const { buildAssets, coverAssetId, outputFormat } = formValues;

  const syncSelectedUploads = useEffectEvent(async (signal: AbortSignal) => {
    const { directUploads } = await config;
    if (directUploads && !signal.aborted) {
      syncUploads(
        draft
          .read()
          .buildAssets.filter(isBuildAsset)
          .map(({ file }) => file)
      );
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    void syncSelectedUploads(controller.signal);
    return () => controller.abort();
  }, [buildAssets, config]);

  const imageAssets = buildAssets.filter(isBuildAsset);
  const coverEntryId = coverAssetId || imageAssets[0]?.id;
  const coverIndex = buildAssets.findIndex(
    (entry) => isBuildAsset(entry) && entry.id === coverEntryId
  );
  const buildCover = formValues.cover && (!coverAssetId || coverIndex !== -1);
  const viewport = getOutputViewport(formValues);
  const isSubmitting = useStore(form.store, (s) => s.isSubmitting) || isSending;

  const pageSettings = {
    cover: buildCover,
    coverIndex,
    direction: formValues.direction,
    spread: formValues.spread,
    splitPolicy: formValues.splitPolicy,
  };
  const plan = useBuildPagePlan(buildAssets, pageSettings, outputFormat);
  const chapterTitles = getChapterTitles(
    outputFormat === "epub"
      ? getChapterRows(formValues.chapters, imageAssets)
      : []
  );
  const pageElementId = (id: string) => `${fieldId}-page-${id}`;
  const showPage = (id: string) =>
    document
      .querySelector<HTMLElement>(`#${CSS.escape(pageElementId(id))}`)
      ?.focus();
  const [activeId, setActiveId] = useState<string | null>(null);

  const handleSubmit: React.SubmitEventHandler<HTMLFormElement> = async (e) => {
    e.preventDefault();
    await form.handleSubmit();
    if (!form.state.isFieldsValid) {
      // The picker shows the error, and may be out of view.
      fileInput.current?.focus();
    }
  };

  const handleAddAuthorField = () => {
    const currentAuthors = form.state.values.authors;
    form.setFieldValue("authors", [
      ...currentAuthors,
      createAuthorField(currentAuthors),
    ]);
  };

  const handleChangeAuthor = (authorId: string, value: string) => {
    const currentAuthors = form.state.values.authors;
    form.setFieldValue(
      "authors",
      currentAuthors.map((author) =>
        author.id === authorId ? { ...author, value } : author
      )
    );
  };

  const handleRemoveAuthor = (authorId: string) => {
    const currentAuthors = form.state.values.authors;
    if (currentAuthors.length <= 1) {
      form.setFieldValue("authors", [createAuthorField(currentAuthors)]);
      return;
    }
    form.setFieldValue(
      "authors",
      currentAuthors.filter((author) => author.id !== authorId)
    );
  };

  const handleReorderAuthors = (nextAuthors: SortableTextFieldItem[]) => {
    form.setFieldValue("authors", nextAuthors);
  };

  const addImages = async (images: readonly BuildAsset[]) => {
    // Another batch, or a language switch, may come while the limits are on
    // the way, so the batch joins the draft as it is then.
    const limits = await config;
    const values = draft.read();
    const nextAssets = [...values.buildAssets, ...images];
    const limitError = validateBuildEntries(nextAssets, limits);
    if (limitError) {
      // The page list stays as it was, so this does not block its submission.
      setError(limitError);
      setSuccess(null);
      return;
    }

    clearClientValidationBlock();
    clearMessages();
    draft.write({ ...values, buildAssets: nextAssets });
  };

  const handleImportFiles = async (selection: BuildSelection) => {
    clearClientValidationBlock();
    clearMessages();
    const result = await importFiles(selection, () => draft.read().buildAssets);
    if (fileInput.current) {
      // Lets the same archive be selected again.
      fileInput.current.value = "";
    }
    if (result && "error" in result) {
      setError(result.error);
    } else if (result) {
      await addImages(result.assets);
    }
  };

  const handleAddBuildFiles = async (
    selection: BuildSelection,
    source: "picker" | "drop"
  ) => {
    if (isSubmitting || isImporting) {
      return;
    }
    if (needsBuildFileImport(selection)) {
      await handleImportFiles(selection);
      return;
    }

    const imageFiles = selection.files.filter(isBuildImageFile);
    if (imageFiles.length === 0) {
      if (source === "drop") {
        setClientValidationError(localized("build.dropImages"));
      } else {
        setError(localized("build.error.selectFiles"));
        setSuccess(null);
      }
      return;
    }

    await addImages(
      imageFiles.toSorted(compareFilesByName).map(createBuildAsset)
    );
  };

  const { isDragOver: isFormDragOver, dragProps } = useDrop(
    (files, transfer) => {
      if (fileInput.current?.disabled === false) {
        return handleAddBuildFiles(
          readDroppedSelection(files, transfer),
          "drop"
        );
      }
    },
    isSubmitting || isImporting
  );

  const handleRemoveImage = (id: string) => {
    clearMessages();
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
      coverAssetId: values.coverAssetId === id ? "" : values.coverAssetId,
    });
  };

  const handleReplaceImage = (id: string, file: File) => {
    if (!isBuildImageFile(file)) {
      setError(localized("build.error.selectImages"));
      setSuccess(null);
      return;
    }
    clearMessages();
    form.setFieldValue("buildAssets", (assets) =>
      assets.map((asset) =>
        asset.id === id && isBuildAsset(asset)
          ? { ...asset, file, path: undefined }
          : asset
      )
    );
  };

  const handleImageOptions = (id: string, options: BuildImageOptions) => {
    clearMessages();
    form.setFieldValue("buildAssets", (assets) =>
      assets.map((asset) =>
        asset.id === id
          ? { ...asset, options: { ...asset.options, ...options } }
          : asset
      )
    );
  };

  const handleRemoveAllImages = () => {
    clearMessages();
    draft.write({
      ...draft.read(),
      buildAssets: [],
      chapters: [],
      coverAssetId: "",
    });
  };

  const handleInsertBlank = async (afterId: string) => {
    const limits = await config;
    const values = draft.read();
    const index = values.buildAssets.findIndex(({ id }) => id === afterId);
    if (isSubmitting || index === -1) {
      return;
    }
    const blank = createBuildBlank();
    const nextAssets = values.buildAssets.toSpliced(index + 1, 0, blank);
    const limitError = validateBuildEntries(nextAssets, limits);
    if (limitError) {
      setError(limitError);
      setSuccess(null);
      return;
    }
    flushSync(() => {
      clearMessages();
      draft.write({ ...values, buildAssets: nextAssets });
    });
    showPage(blank.id);
  };

  const sortImages = (compare: (a: BuildAsset, b: BuildAsset) => number) => {
    form.setFieldValue("buildAssets", (entries) => {
      const sorted = entries.filter(isBuildAsset).toSorted(compare).values();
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
      if (!signal.aborted && draft.read().buildAssets === entries) {
        setIsClientValidationBlocked(Boolean(message));
        setError(message);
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
    useSensor(SortableKeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragStart = ({ active }: DragStartEvent) => {
    if (isSubmitting) {
      return;
    }
    setActiveId(String(active.id));
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveId(null);
    if (isSubmitting || !over || active.id === over.id) {
      return;
    }

    const oldIndex = buildAssets.findIndex((asset) => asset.id === active.id);
    const newIndex = buildAssets.findIndex((asset) => asset.id === over.id);

    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
      return;
    }

    clearMessages();
    form.setFieldValue(
      "buildAssets",
      arrayMove(buildAssets, oldIndex, newIndex)
    );
  };

  return (
    <div className="relative min-w-0" {...dragProps}>
      {isFormDragOver && <DropOverlay message={t("build.dropOverlay")} />}

      <form
        className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start xl:grid-cols-[minmax(0,1fr)_25rem]"
        // A field in a closed section would block the submission unseen.
        noValidate
        onSubmit={handleSubmit}
      >
        <Card className="grid min-w-0 gap-4 p-fluid-sm">
          <h2 className="sr-only">{t("build.editor.pages")}</h2>
          <UploadFeedback
            queue={queue}
            disabled={isSubmitting}
            showError={false}
          />
          {buildImport && (
            <BuildImportNotice
              source={buildImport}
              disabled={isSubmitting}
              onApply={() => {
                setIsLanguagePicked(!!buildImport.metadata.language);
                draft.write(applyBuildImport(draft.read(), buildImport));
                setBuildImport(null);
                clearMessages();
                openDetails(metadataDetails.current);
              }}
              onKeep={() => setBuildImport(null)}
            />
          )}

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
              <BuildFilePicker
                ref={fileInput}
                error={field.state.meta.errors[0]?.(intl)}
                hasPages={buildAssets.length > 0}
                id={`${fieldId}-images`}
                imageCount={imageAssets.length}
                disabled={isSubmitting}
                onSelect={(selection) =>
                  handleAddBuildFiles(selection, "picker")
                }
              />
            )}
          </form.Field>
          {buildAssets.length > 0 && (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => sortImages(compareBuildAssetsByName)}
                >
                  {t("build.sortByName")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() =>
                    sortImages((a, b) =>
                      compareFilesByLastModified(a.file, b.file)
                    )
                  }
                >
                  {t("build.sortByDate")}
                </Button>
                <PageNavigator plan={plan} onShowPage={showPage} />
                {/* Apart from the commands that keep every page. */}
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="destructive"
                  disabled={isSubmitting}
                  onClick={handleRemoveAllImages}
                >
                  <Trash2 aria-hidden="true" size={14} />
                  {t("build.removeAll")}
                </Button>
              </div>
              <Suspense
                fallback={<div className="h-32 rounded-control bg-muted" />}
              >
                <SortableImagePreviewList
                  sensors={sensors}
                  settings={pageSettings}
                  title={formValues.title.trim() || t("build.untitled")}
                  viewport={viewport}
                  qualityValues={formValues.imageQuality}
                  plan={plan}
                  chapters={chapterTitles}
                  pageElementId={pageElementId}
                  activeId={activeId}
                  isSubmitting={isSubmitting}
                  uploads={queue}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onDragCancel={() => setActiveId(null)}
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
                            {t("build.chapters.image", {
                              index: index + 1,
                              name: file.name,
                            })}
                          </option>
                        ))}
                      </SelectInput>
                    </label>
                  )}
                </form.Field>
              )}
              {buildCover && coverEntryId && (
                <ShowPageButton
                  label={t("build.pageEdits.showCover")}
                  range={plan.rangesById.get(coverEntryId)}
                  onClick={() => showPage(coverEntryId)}
                />
              )}
            </div>
          )}
          <EpubOnly format={outputFormat}>
            <form.Field name="chapters">
              {(field) => (
                <BuildChapterControls
                  assets={imageAssets}
                  disabled={isSubmitting}
                  markers={field.state.value}
                  ranges={plan.rangesById}
                  onShowPage={showPage}
                  onChange={field.handleChange}
                />
              )}
            </form.Field>
          </EpubOnly>
          <DiscardUploads
            queue={queue}
            disabled={isSubmitting}
            onDiscard={() => {
              cancelImport();
              readQueue()?.discardAll();
              draft.write(getEmptyBuildValues());
              setBuildImport(null);
              clearOutput();
              setGenerated(null);
              setFailure(null);
              setProfileResult(null);
              setIsLanguagePicked(false);
              clearMessages();
              clearClientValidationBlock();
              if (fileInput.current) {
                fileInput.current.value = "";
              }
            }}
          />
        </Card>

        {/* Below lg the parts join the form's own column, where the actions
            stay in view next to the pages as well. */}
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:tall:sticky lg:tall:top-4 lg:tall:max-h-[calc(100dvh-6rem)]">
          <Card className="@container relative min-w-0 p-fluid-sm lg:tall:min-h-0 lg:tall:overflow-y-auto">
            <div className="grid gap-4">
              <h2 className="m-0 text-lg font-medium">
                {t("build.editor.settings")}
              </h2>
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

                  const { adjusted, settings } = applyBuildPresetLimits(
                    preset,
                    limits
                  );
                  draft.write({ ...current, ...settings });
                  return adjusted ? "adjusted" : "applied";
                }}
              />
              <form.Field name="outputFormat">
                {(field) => (
                  <BuildOutputFormatControl
                    disabled={isSubmitting}
                    id={`${fieldId}-output-format`}
                    value={field.state.value}
                    onChange={field.handleChange}
                  />
                )}
              </form.Field>
              <section
                aria-labelledby={`${fieldId}-book`}
                className="grid gap-3"
              >
                <h3 className="m-0 font-medium" id={`${fieldId}-book`}>
                  {t("build.editor.book")}
                </h3>
                <div className="grid items-start gap-3 @2xl:grid-cols-2">
                  <form.Field name="title">
                    {(field) => (
                      <div className="grid gap-1.5">
                        <label
                          className="font-medium"
                          htmlFor={`${fieldId}-title`}
                        >
                          {t("build.title")}
                        </label>
                        <TextInput
                          id={`${fieldId}-title`}
                          type="text"
                          value={field.state.value}
                          onValueChange={field.handleChange}
                          placeholder={t("build.untitled")}
                          maxLength={120}
                          disabled={isSubmitting}
                        />
                      </div>
                    )}
                  </form.Field>
                  <EpubOnly format={outputFormat}>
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
                  </EpubOnly>
                  <EpubOnly format={outputFormat}>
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
                              <SelectInput
                                disabled
                                id={`${fieldId}-language`}
                              />
                            }
                          >
                            <EpubLanguageSelect
                              disabled={isSubmitting}
                              id={`${fieldId}-language`}
                              isPicked={isLanguagePicked}
                              onDefault={(language) =>
                                field.setValue(language, {
                                  dontUpdateMeta: true,
                                })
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
                  </EpubOnly>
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
                          <option value="rtl">
                            {t("build.direction.rtl")}
                          </option>
                          <option value="ltr">
                            {t("build.direction.ltr")}
                          </option>
                        </SelectInput>
                      </div>
                    )}
                  </form.Field>
                </div>
              </section>
              <section
                aria-labelledby={`${fieldId}-advanced`}
                className="grid gap-3"
              >
                <h3 className="m-0 font-medium" id={`${fieldId}-advanced`}>
                  {t("build.editor.advanced")}
                </h3>
                <details
                  ref={settingsDetails}
                  className="rounded-control border border-border px-3 py-2"
                >
                  <summary className="cursor-pointer font-medium">
                    {t("build.settings")}
                  </summary>
                  <div className="mt-3 grid gap-4">
                    <div className="grid items-start gap-3 @2xl:grid-cols-3">
                      <EpubOnly format={outputFormat}>
                        <form.Field name="layout">
                          {(field) => (
                            <label className="grid gap-1.5 font-medium">
                              {t("build.layout.label")}
                              <SelectInput
                                value={field.state.value}
                                onValueChange={(next) => {
                                  if (
                                    next === "pre-paginated" ||
                                    next === "reflowable"
                                  ) {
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
                      </EpubOnly>
                      <EpubOnly format={outputFormat}>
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
                                <option value="right">
                                  {t("build.spread.right")}
                                </option>
                                <option value="left">
                                  {t("build.spread.left")}
                                </option>
                                <option value="center">
                                  {t("build.spread.center")}
                                </option>
                              </SelectInput>
                            </div>
                          )}
                        </form.Field>
                      </EpubOnly>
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
                    <div className="grid items-start gap-4 @2xl:grid-cols-2">
                      {hasFixedLayout(formValues) && (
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
                        <EpubOnly format={outputFormat}>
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
                        </EpubOnly>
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

                <EpubOnly format={outputFormat}>
                  <details
                    ref={metadataDetails}
                    className="rounded-control border border-border px-3 py-2"
                  >
                    <summary className="cursor-pointer font-medium">
                      {t("build.metadata.label")}
                    </summary>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {t("build.metadata.rebuildLimits")}
                    </p>
                    <form.Field name="metadata">
                      {(field) => (
                        <BuildMetadataControls
                          authors={formValues.authors}
                          disabled={isSubmitting}
                          value={field.state.value}
                          onChange={field.handleChange}
                          onAuthorSortKey={(id, fileAs) =>
                            form.setFieldValue("authors", (authors) =>
                              authors.map((author) =>
                                author.id === id
                                  ? { ...author, fileAs }
                                  : author
                              )
                            )
                          }
                        />
                      )}
                    </form.Field>
                  </details>
                </EpubOnly>
              </section>
            </div>
          </Card>
          <Card
            className="z-20 min-w-0 shrink-0 bg-surface p-3 lg:border-t-0 tall:sticky tall:bottom-0 tall:max-h-[45dvh] tall:overflow-y-auto"
            data-build-actions
          >
            <BuildActions
              disabled={isSubmitting || isClientValidationBlocked || !viewport}
              error={error}
              pending={isSubmitting}
              plan={plan}
              profileResult={profileResult}
              queue={queue}
              success={success}
              values={formValues}
              viewportInvalid={!viewport}
            />
          </Card>
        </div>
      </form>
    </div>
  );
};
