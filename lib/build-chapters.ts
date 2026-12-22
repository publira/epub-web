import * as z from "zod";

export const maxChapters = 256;
export const maxChapterDepth = 7;
export const maxChapterTitleBytes = 1024;
const maxChapterTextBytes = 16 * 1024;

export const chapterEntriesSchema = z
  .array(
    z.object({
      depth: z.int().min(0).max(maxChapterDepth).default(0),
      imageIndex: z.int().nonnegative().optional(),
      title: z.string().min(1).max(maxChapterTitleBytes),
    })
  )
  .max(maxChapters);

export type ChapterEntry = z.infer<typeof chapterEntriesSchema>[number];

export interface ChapterMarker {
  assetId?: string;
  id: string;
  parentId?: string;
  title: string;
}

export interface ChapterRow extends ChapterMarker {
  depth: number;
  imageIndex?: number;
}

const getHeadingPositions = (
  markers: ReadonlyMap<string, ChapterMarker>,
  assetIndices: ReadonlyMap<string, number>,
  includeBlank: boolean
) => {
  const firstChildIndices = new Map<string, number>();

  for (const marker of markers.values()) {
    const index = marker.assetId && assetIndices.get(marker.assetId);
    if (typeof index !== "number" || !(includeBlank || marker.title.trim())) {
      continue;
    }
    let parent = markers.get(marker.parentId ?? "");
    while (parent) {
      if (!parent.assetId) {
        const first = firstChildIndices.get(parent.id) ?? index;
        firstChildIndices.set(parent.id, Math.min(first, index));
      }
      parent = markers.get(parent.parentId ?? "");
    }
  }
  return firstChildIndices;
};

export const getChapterRows = (
  markers: readonly ChapterMarker[],
  assets: readonly { id: string }[],
  includeBlank = false
): ChapterRow[] => {
  const assetIndices = new Map(assets.map(({ id }, index) => [id, index]));
  const byId = new Map(markers.map((marker) => [marker.id, marker]));
  const firstChildIndices = getHeadingPositions(
    byId,
    assetIndices,
    includeBlank
  );
  const ordered = markers
    .flatMap((marker) => {
      if (!(includeBlank || marker.title.trim())) {
        return [];
      }
      const imageIndex = marker.assetId
        ? assetIndices.get(marker.assetId)
        : undefined;
      const position = marker.assetId
        ? imageIndex
        : firstChildIndices.get(marker.id);
      return position === undefined ? [] : [{ imageIndex, marker, position }];
    })
    .toSorted((a, b) => a.position - b.position);

  // Each section can only contain a contiguous run of links in spine order.
  // Keep a parent when it is still open and promote a marker when it is not.
  const ancestors: string[] = [];
  const rows: ChapterRow[] = [];
  for (const { imageIndex, marker } of ordered) {
    let { parentId } = marker;
    while (parentId && !ancestors.includes(parentId)) {
      parentId = byId.get(parentId)?.parentId;
    }
    const depth = Math.min(
      ancestors.lastIndexOf(parentId ?? "") + 1,
      maxChapterDepth
    );
    ancestors.length = depth;
    parentId = ancestors.at(-1);
    ancestors.push(marker.id);
    rows.push({ ...marker, depth, imageIndex, parentId });
  }

  // Reordering can leave a heading with no children still in its section.
  const retained = new Set<string>();
  for (const row of rows.toReversed()) {
    if (row.assetId || retained.has(row.id)) {
      retained.add(row.id);
      if (row.parentId) {
        retained.add(row.parentId);
      }
    }
  }
  return rows.filter(({ id }) => retained.has(id));
};

/** The titles in the table of contents that start at each image, by its ID. */
export const getChapterTitles = (
  rows: readonly ChapterRow[]
): Map<string, string[]> => {
  const titles = new Map<string, string[]>();
  for (const { assetId, title } of rows) {
    if (assetId && title.trim()) {
      titles.set(assetId, [...(titles.get(assetId) ?? []), title.trim()]);
    }
  }
  return titles;
};

export const getChapterEntries = (
  rows: readonly ChapterRow[]
): ChapterEntry[] =>
  rows.map(({ depth, imageIndex, title }) => ({
    depth,
    imageIndex,
    title: title.trim(),
  }));

export const chapterTitlesFit = (entries: readonly ChapterEntry[]): boolean => {
  const encoder = new TextEncoder();
  let remaining = maxChapterTextBytes;
  return entries.every(({ title }) => {
    const bytes = encoder.encode(title).length;
    remaining -= bytes;
    return bytes <= maxChapterTitleBytes && remaining >= 0;
  });
};

export const importChapterMarkers = (
  entries: readonly ChapterEntry[],
  assetsByIndex: ReadonlyMap<number, string>,
  sourceKey: string
): ChapterMarker[] => {
  const parents: (string | undefined)[] = [];
  return entries.flatMap(({ depth, imageIndex, title }, index) => {
    const id = `${sourceKey}-chapter-${index}`;
    const parentId = parents[depth - 1];
    const assetId =
      imageIndex === undefined ? undefined : assetsByIndex.get(imageIndex);
    const survives = imageIndex === undefined || assetId !== undefined;
    parents[depth] = survives ? id : parentId;
    return survives ? [{ assetId, id, parentId, title }] : [];
  });
};

export const removeChapterMarker = (
  markers: readonly ChapterMarker[],
  removed: ChapterMarker
): ChapterMarker[] =>
  markers.flatMap((marker) =>
    marker.id === removed.id
      ? []
      : [
          marker.parentId === removed.id
            ? { ...marker, parentId: removed.parentId }
            : marker,
        ]
  );
