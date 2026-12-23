import * as z from "zod";

import type { BuildAsset, BuildBlank } from "./build";
import { buildBackgroundPattern, buildRotations, isBuildAsset } from "./build";
import {
  chapterEntriesSchema,
  getChapterRows,
  maxChapterTitleBytes,
} from "./build-chapters";
import {
  editBuildMetadata,
  getEmptyBuildValues,
  serializeBuildMetadata,
} from "./build-draft";
import { buildProfileSchema } from "./build-profile";
import { buildSettingsSchema, viewportValuesSchema } from "./build-settings";
import { draftRefKey, draftRefSchema } from "./editor-draft";
import type { DraftRef } from "./editor-draft";
import type { Drafts } from "./editor-drafts";
import { extractedAssetURL, storageAssetURL } from "./mutations";
import type { ExtractResult } from "./mutations";
import { extractMetadataSchema, extractedPageSchema } from "./publication";
import { UploadQueue } from "./uploads";
import type { StoredImage, UploadMode, UploadSource } from "./uploads";

const fileInfo = z.object({
  lastModified: z.number(),
  name: z.string(),
  ref: draftRefSchema.optional(),
  size: z.int().nonnegative(),
  type: z.string(),
});

const buildMetadata = extractMetadataSchema
  .omit({ language: true, layout: true, omitted: true, title: true })
  .extend({ reuseIdentifier: z.boolean() });

const chapterMarkers = z
  .array(
    z.object({
      assetId: z.string().optional(),
      id: z.string().min(1),
      parentId: z.string().optional(),
      title: z.string().max(maxChapterTitleBytes),
    })
  )
  .refine((markers) => {
    const seen = new Set<string>();
    for (const { id, parentId } of markers) {
      if (seen.has(id) || (parentId && !seen.has(parentId))) {
        return false;
      }
      seen.add(id);
    }
    return true;
  });

const pageOptions = z.object({
  background: z.string().regex(buildBackgroundPattern).optional(),
  placement: z.enum(["auto", "center", "left", "right"]).optional(),
});

const savedBuildAsset = z.object({
  file: fileInfo,
  id: z.string(),
  importKey: z.string().optional(),
  options: pageOptions.extend({
    rotation: z.literal(buildRotations).optional(),
    split: z.enum(["auto", "keep", "split"]).optional(),
  }),
  path: z.string().optional().catch(undefined),
});

const savedBuildBlank = z.strictObject({
  id: z.string(),
  options: pageOptions,
});

// A saved draft outlives a deploy, and one that fails the editor schema can
// only be discarded. Give a new field `.default()` or `.catch()`, or bump the
// document version with a migration.
const build = buildSettingsSchema.extend({
  authors: z.array(
    z.object({
      fileAs: z.string().optional(),
      id: z.string(),
      value: z.string(),
    })
  ),
  buildAssets: z
    .array(z.union([savedBuildAsset, savedBuildBlank]))
    .refine(
      (entries) => entries.filter((entry) => "file" in entry).length <= 256
    ),
  chapters: chapterMarkers.default([]),
  cover: z.boolean(),
  coverAssetId: z.string(),
  language: z.string(),
  metadata: buildMetadata,
  profile: buildProfileSchema.default("none"),
  title: z.string(),
});

const queue = z.object({
  project: z.uuid().optional(),
  retained: z.array(z.uuid()).max(24),
});

const buildOutputSchema = z.object({
  asset: z.uuid(),
  filename: z.string(),
  project: z.uuid(),
});

export type BuildDraftOutput = z.infer<typeof buildOutputSchema>;

const extractOutput = z.object({
  archive: z.uuid().nullable(),
  chapters: chapterEntriesSchema.optional(),
  images: z
    .array(
      z.object({
        page: extractedPageSchema.optional(),
        source: fileInfo,
        sourceIndex: z.int().nonnegative().optional(),
      })
    )
    .max(256),
  metadata: extractMetadataSchema.optional(),
  project: z.uuid(),
  readingDirection: z.enum(["ltr", "rtl"]),
  sourceName: z.string().optional(),
  spreadStartIndex: z.int().nonnegative(),
  title: z.string(),
  zipFilename: z.string(),
});

const editorSchema = z.object({
  build,
  buildImport: z
    .object({
      chapters: chapterMarkers.optional(),
      coverAssetId: z.string().optional(),
      direction: z.enum(["ltr", "rtl"]),
      metadata: extractMetadataSchema,
      project: z.uuid().optional(),
      viewport: viewportValuesSchema,
    })
    .nullish(),
  buildOutput: buildOutputSchema.nullish(),
  buildQueue: queue.optional(),
  extractFile: fileInfo.nullable(),
  extractQueue: queue.optional(),
  extractResult: extractOutput.optional(),
  languagePicked: z.boolean(),
  selected: z.array(z.string()).max(256),
});

type SavedFile = z.infer<typeof fileInfo>;

const outputRef = (project: string, asset: string): DraftRef => ({
  asset,
  kind: "output",
  project,
});

const describeFile = (file: UploadSource, ref?: DraftRef): SavedFile => ({
  lastModified: file.lastModified,
  name: file.name,
  ref:
    "project" in file
      ? {
          asset: file.id,
          kind: file.input ? "input" : "output",
          project: file.project,
        }
      : ref,
  size: file.size,
  type: file.type,
});

const getQueue = (drafts: Drafts, mode: UploadMode) =>
  drafts.get(`${mode}.uploads`) as UploadQueue | undefined;

const getQueueSnapshot = (drafts: Drafts, mode: UploadMode) =>
  getQueue(drafts, mode)?.draftState();

const emptyBuild = getEmptyBuildValues();

const retainedProjects = (value: z.infer<typeof queue> | undefined) =>
  value?.project ? [...value.retained, value.project] : (value?.retained ?? []);

const saveExtraction = (
  result: ExtractResult | null | undefined,
  addRef: (ref: DraftRef | undefined) => void
) => {
  if (!result || !("project" in result)) {
    return;
  }
  const { archive, images, ...details } = result;
  if (archive) {
    addRef(outputRef(result.project, archive));
  }
  return {
    ...details,
    archive,
    images: images.flatMap((image) => {
      if (!("source" in image)) {
        return [];
      }
      const source = describeFile(image.source);
      addRef(source.ref);
      return [{ page: image.page, source, sourceIndex: image.sourceIndex }];
    }),
  };
};

/** Snapshot only serializable editing values and authorized references. */
export const captureDraft = (drafts: Drafts) => {
  const values =
    (drafts.get("build.values") as typeof emptyBuild | undefined) ?? emptyBuild;
  const languagePicked = drafts.get("build.isLanguagePicked") === true;
  const buildQueue = getQueueSnapshot(drafts, "build");
  const extractQueue = getQueueSnapshot(drafts, "extract");
  const extractFile = (
    drafts.get("extract.values") as
      | { extractFile: UploadSource | null }
      | undefined
  )?.extractFile;
  const result = drafts.get("extract.result") as
    | ExtractResult
    | null
    | undefined;
  const buildImport = drafts.get("build.import") as z.infer<
    typeof editorSchema
  >["buildImport"];
  const currentOutput = drafts.get("build.result") as
    | BuildDraftOutput
    | null
    | undefined;
  const buildResult =
    currentOutput &&
    (currentOutput.project === buildQueue?.project ||
      buildQueue?.retained.includes(currentOutput.project))
      ? currentOutput
      : null;
  const refs = new Map<string, DraftRef>();
  const projects = new Set<string>();

  const addRef = (ref: DraftRef | undefined) => {
    if (ref) {
      refs.set(draftRefKey(ref), ref);
      projects.add(ref.project);
    }
  };

  const saveQueue = (snapshot: ReturnType<typeof getQueueSnapshot>) => {
    if (!snapshot) {
      return;
    }
    const { project, retained } = snapshot;
    if (project) {
      projects.add(project);
    }
    for (const id of retained) {
      projects.add(id);
    }
    return { project, retained };
  };

  const saveFiles = (snapshot: ReturnType<typeof getQueueSnapshot>) => {
    const ids = new Map<UploadSource, string[]>();
    for (const { file, id } of snapshot?.files ?? []) {
      const occurrences = ids.get(file) ?? [];
      occurrences.push(id);
      ids.set(file, occurrences);
    }
    return (file: UploadSource) => {
      const asset = ids.get(file)?.shift();
      const ref =
        snapshot?.project && asset
          ? { asset, kind: "input" as const, project: snapshot.project }
          : undefined;
      const saved = describeFile(file, ref);
      addRef(saved.ref);
      return saved;
    };
  };

  const saveBuildFile = saveFiles(buildQueue);
  const savedBuild = {
    ...values,
    buildAssets: values.buildAssets.map((entry) =>
      isBuildAsset(entry)
        ? {
            ...entry,
            file: saveBuildFile(entry.file),
            // Local extraction uses a Blob URL as a transient gallery key.
            importKey: "project" in entry.file ? entry.importKey : undefined,
          }
        : entry
    ),
    language: languagePicked ? values.language : "",
    metadata: serializeBuildMetadata(values.metadata),
  };

  const extractResult = saveExtraction(result, addRef);
  if (buildResult) {
    addRef(outputRef(buildResult.project, buildResult.asset));
  }

  const editor = {
    build: savedBuild,
    buildImport,
    buildOutput: buildResult,
    buildQueue: saveQueue(buildQueue),
    extractFile: extractFile ? saveFiles(extractQueue)(extractFile) : null,
    extractQueue: saveQueue(extractQueue),
    extractResult,
    languagePicked,
    selected: extractResult
      ? ((drafts.get("extract.selected") as string[] | undefined) ?? [])
      : [],
  };
  if (
    projects.size === 0 &&
    !editor.extractFile &&
    !extractResult &&
    !buildImport &&
    !languagePicked &&
    JSON.stringify(savedBuild) === JSON.stringify(emptyBuild)
  ) {
    return null;
  }
  return {
    editor,
    projects: [...projects],
    refs: [...refs.values()],
    version: 1 as const,
  };
};

interface RestoredProjects {
  /** The projects whose inputs have to be decrypted. */
  encrypted: readonly string[];
  /** The projects the saved document refers to. */
  savedProjects: ReadonlySet<string>;
}

const noProjects: RestoredProjects = {
  encrypted: [],
  savedProjects: new Set(),
};

const toStoredImage = (
  file: Omit<SavedFile, "ref">,
  { asset, kind, project }: DraftRef,
  encrypted: boolean
): StoredImage => ({
  ...file,
  id: asset,
  project,
  ...(kind === "input"
    ? {
        input: true,
        url: storageAssetURL(project, asset, "input"),
        ...(encrypted && { encrypted: true }),
      }
    : { url: extractedAssetURL(project, asset) }),
});

export const restoreDraft = (
  drafts: Drafts,
  data: unknown,
  available: DraftRef[],
  discarded: string[],
  { encrypted, savedProjects }: RestoredProjects = noProjects
) => {
  // Validate the entire document before changing any editor state.
  const editor = editorSchema.parse(data);
  const found = new Set(available.map(draftRefKey));
  const preserved = new Set([
    ...savedProjects,
    ...retainedProjects(editor.buildQueue),
    ...retainedProjects(editor.extractQueue),
    ...available.map(({ project }) => project),
  ]);
  const missingFiles: string[] = [];
  let missingOutputs = 0;
  const readFile = (
    { ref, ...file }: SavedFile,
    missing: () => void
  ): StoredImage | null => {
    if (!ref || !found.has(draftRefKey(ref))) {
      missing();
      return null;
    }
    return toStoredImage(file, ref, encrypted.includes(ref.project));
  };

  const buildAssets = editor.build.buildAssets.flatMap<
    (BuildAsset & { file: StoredImage }) | BuildBlank
  >((entry) => {
    if (!("file" in entry)) {
      return [entry];
    }
    const file = readFile(entry.file, () => missingFiles.push(entry.file.name));
    return file ? [{ ...entry, file }] : [];
  });
  const extractFile = editor.extractFile
    ? readFile(editor.extractFile, () =>
        missingFiles.push(editor.extractFile?.name ?? "")
      )
    : null;
  const { buildOutput } = editor;
  const validBuildOutput =
    buildOutput &&
    found.has(draftRefKey(outputRef(buildOutput.project, buildOutput.asset)));
  if (buildOutput && !validBuildOutput) {
    missingOutputs += 1;
  }
  let extractResult: ExtractResult | null = null;
  if (editor.extractResult) {
    const { archive, images, ...details } = editor.extractResult;
    const recoveredArchive =
      archive && found.has(draftRefKey(outputRef(details.project, archive)))
        ? archive
        : null;
    if (archive && !recoveredArchive) {
      missingOutputs += 1;
    }
    const recoveredImages = images.flatMap(
      ({ page, source, sourceIndex }, index) => {
        const file = readFile(source, () => {
          missingOutputs += 1;
        });
        return file
          ? [
              {
                mimeType: file.type,
                name: file.name,
                page,
                source: file,
                sourceIndex: sourceIndex ?? index,
                url: file.url,
              },
            ]
          : [];
      }
    );
    if (recoveredArchive || recoveredImages.length > 0) {
      extractResult = {
        ...details,
        archive: recoveredArchive,
        images: recoveredImages,
        spreadStartIndex: Math.min(
          details.spreadStartIndex,
          recoveredImages.length
        ),
      };
    }
  }
  const revoked = new Set(discarded);
  const activeProject = (project: string | undefined, hasInputs: boolean) =>
    project && hasInputs && !revoked.has(project) ? project : undefined;
  const activeExtract = activeProject(
    editor.extractQueue?.project,
    !!extractFile
  );
  const recoveredAssets = buildAssets.filter((entry) => "file" in entry);
  const activeBuild = activeProject(
    editor.buildQueue?.project,
    recoveredAssets.length > 0
  );
  const missingBuildAssets = editor.build.buildAssets.flatMap((entry) => {
    const ref = "file" in entry ? entry.file.ref : undefined;
    return ref &&
      ref.kind === "input" &&
      ref.project === activeBuild &&
      !found.has(draftRefKey(ref))
      ? [ref.asset]
      : [];
  });

  drafts.set(
    "build.uploads",
    UploadQueue.restore(
      "build",
      activeBuild,
      recoveredAssets.map(({ file }) => file),
      retainedProjects(editor.buildQueue).filter((id) => !revoked.has(id)),
      {
        missing: missingBuildAssets,
        previous: getQueue(drafts, "build"),
        preserved,
      }
    )
  );
  drafts.set(
    "extract.uploads",
    UploadQueue.restore(
      "extract",
      activeExtract,
      extractFile ? [extractFile] : [],
      retainedProjects(editor.extractQueue).filter((id) => !revoked.has(id)),
      { previous: getQueue(drafts, "extract"), preserved }
    )
  );
  drafts.set("build.isLanguagePicked", editor.languagePicked);
  drafts.set("build.values", {
    ...editor.build,
    buildAssets,
    chapters: getChapterRows(editor.build.chapters, recoveredAssets, true),
    coverAssetId: recoveredAssets.some(
      ({ id }) => id === editor.build.coverAssetId
    )
      ? editor.build.coverAssetId
      : "",
    metadata: editBuildMetadata(editor.build.metadata),
  });
  drafts.set("build.import", editor.buildImport ?? null);
  drafts.set("build.result", validBuildOutput ? buildOutput : null);
  drafts.set("build.error", null);
  drafts.set("build.failure", null);
  drafts.set("build.generated", null);
  drafts.set("build.isClientValidationBlocked", false);
  drafts.set("build.profileResult", null);
  drafts.set("build.success", null);
  drafts.set("build.presetApplication", undefined);

  // A selection or a deferred form reset may belong to the EPUB being replaced.
  drafts.set("extract.selection", undefined);
  drafts.set("extract.shouldResetForm", false);
  drafts.set("extract.error", null);
  drafts.set("extract.isClientValidationBlocked", false);
  drafts.set("extract.inspection", null);
  drafts.set("extract.success", null);
  drafts.set("extract.transferred", 0);
  drafts.set("extract.values", { extractFile });
  drafts.set("extract.result", extractResult);
  const recoveredKeys = new Set(
    extractResult?.images.map((image) =>
      "source" in image ? image.source.id : ""
    )
  );
  drafts.set(
    "extract.selected",
    editor.selected.filter((id) => recoveredKeys.has(id))
  );

  return { missingFiles, missingOutputs };
};
