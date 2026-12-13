import { isBuildAsset } from "#lib/build";
import type { BuildEntry } from "#lib/build";
import { getChapterRows } from "#lib/build-chapters";
import type { ChapterMarker } from "#lib/build-chapters";
import { defaultBuildSettings } from "#lib/build-settings";
import type { ViewportValues } from "#lib/build-settings";
import type { BuildMetadata, ExtractMetadata } from "#lib/publication";

import type { SortableTextFieldItem } from "../ui/addable-sortable-text-fields";

export interface BuildAuthor extends SortableTextFieldItem {
  fileAs?: string;
}

const defaultAuthorFields: BuildAuthor[] = [{ id: "author-1", value: "" }];

export interface MetadataValues extends Omit<BuildMetadata, "creators"> {
  reuseIdentifier: boolean;
}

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

export const applyBuildImport = (
  draft: ReturnType<typeof getEmptyBuildValues>,
  source: BuildImport
): ReturnType<typeof getEmptyBuildValues> => {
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
    metadata: { ...optional, reuseIdentifier: false },
    spread: direction === "ltr" ? "left" : "right",
    title: title ?? "",
    viewport,
  };
};
