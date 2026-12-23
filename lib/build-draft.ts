import { isBuildAsset } from "./build";
import type { BuildEntry } from "./build";
import { getChapterRows } from "./build-chapters";
import type { ChapterMarker } from "./build-chapters";
import { defaultBuildSettings } from "./build-settings";
import type { ViewportValues } from "./build-settings";
import type { BuildMetadata, ExtractMetadata } from "./publication";

export interface BuildAuthor {
  fileAs?: string;
  id: string;
  value: string;
}

const defaultAuthorFields: BuildAuthor[] = [{ id: "author-1", value: "" }];

export const buildMetadataListFields = [
  "publishers",
  "descriptions",
  "subjects",
  "rights",
  "contributors",
] as const;

type MetadataListField = (typeof buildMetadataListFields)[number];

interface MetadataRow {
  id: string;
  value: string;
}

type DraftMetadata<T> = Omit<BuildMetadata, "creators" | MetadataListField> &
  Partial<Record<MetadataListField, T[]>> & { reuseIdentifier: boolean };

export type MetadataValues = DraftMetadata<MetadataRow>;

export const createBuildMetadataRow = (value = ""): MetadataRow => ({
  id: crypto.getRandomValues(new Uint32Array(4)).join("-"),
  value,
});

// Row identity is local to the editing session. External metadata and saved
// drafts use lists of strings.
const mapMetadataLists = <T, U>(
  metadata: DraftMetadata<T>,
  map: (value: T) => U
): DraftMetadata<U> => ({
  ...metadata,
  contributors: metadata.contributors?.map(map),
  descriptions: metadata.descriptions?.map(map),
  publishers: metadata.publishers?.map(map),
  rights: metadata.rights?.map(map),
  subjects: metadata.subjects?.map(map),
});

export const editBuildMetadata = (
  metadata: DraftMetadata<string>
): MetadataValues => mapMetadataLists(metadata, createBuildMetadataRow);

export const serializeBuildMetadata = (
  metadata: MetadataValues
): DraftMetadata<string> => mapMetadataLists(metadata, ({ value }) => value);

export interface BuildImport {
  chapters?: ChapterMarker[];
  coverAssetId?: string;
  direction: "ltr" | "rtl";
  metadata: ExtractMetadata;
  project?: string;
  viewport: ViewportValues;
}

// The language is left empty until the supported languages arrive, and then
// follows the interface language until the user picks one.
export const getEmptyBuildValues = () => ({
  ...defaultBuildSettings,
  authors: defaultAuthorFields,
  buildAssets: [] as BuildEntry[],
  chapters: [] as ChapterMarker[],
  cover: true,
  coverAssetId: "",
  language: "",
  metadata: { reuseIdentifier: false } as MetadataValues,
  title: "",
});

export type BuildValues = ReturnType<typeof getEmptyBuildValues>;

const isSameEntry = (a: BuildEntry, b: BuildEntry) =>
  a === b ||
  (a.id === b.id &&
    // JSON holds nothing of a file.
    (isBuildAsset(a) && a.file) === (isBuildAsset(b) && b.file) &&
    JSON.stringify(a.options) === JSON.stringify(b.options));

/** Whether two drafts hold the same pages and settings. */
export const isSameBuild = (a: BuildValues, b: BuildValues): boolean => {
  const { buildAssets: entries, ...settings } = a;
  const { buildAssets: otherEntries, ...otherSettings } = b;
  return (
    entries.length === otherEntries.length &&
    entries.every((entry, index) => isSameEntry(entry, otherEntries[index])) &&
    Object.entries(settings).every(
      ([key, value]) =>
        JSON.stringify(value) ===
        JSON.stringify(otherSettings[key as keyof typeof otherSettings])
    )
  );
};

export const applyBuildImport = (
  draft: BuildValues,
  source: BuildImport
): BuildValues => {
  const { coverAssetId, direction, metadata, viewport } = source;
  const {
    creators,
    language,
    layout,
    omitted: _omitted,
    title,
    ...optional
  } = metadata;
  const images = draft.buildAssets.filter(isBuildAsset);
  const cover = !!coverAssetId && images.some(({ id }) => id === coverAssetId);
  const existing = new Set(draft.chapters.map(({ id }) => id));
  const imported = getChapterRows(source.chapters ?? [], images);

  return {
    ...draft,
    authors: creators?.length
      ? creators.map(({ fileAs, name }, index) => ({
          fileAs,
          id: `author-${index + 1}`,
          value: name,
        }))
      : defaultAuthorFields,
    chapters: [
      ...draft.chapters,
      ...imported.filter(({ id }) => !existing.has(id)),
    ],
    cover,
    coverAssetId: cover ? coverAssetId : "",
    direction,
    language: language ?? "",
    layout: layout === "unknown" ? "pre-paginated" : layout,
    metadata: editBuildMetadata({ ...optional, reuseIdentifier: false }),
    spread: direction === "ltr" ? "left" : "right",
    title: title ?? "",
    viewport,
  };
};

export const getBuildMetadata = (
  value: MetadataValues,
  authors: BuildAuthor[]
): BuildMetadata | undefined => {
  const { reuseIdentifier, identifier, ...rest } =
    serializeBuildMetadata(value);
  const creators = authors.flatMap(({ value: name, fileAs }) =>
    name.trim()
      ? [{ fileAs: fileAs?.trim() || undefined, name: name.trim() }]
      : []
  );
  const metadata = {
    ...rest,
    creators: creators.some(({ fileAs }) => fileAs) ? creators : undefined,
    identifier: reuseIdentifier ? identifier?.trim() : undefined,
  };
  return Object.values(metadata).some(Boolean) ? metadata : undefined;
};
