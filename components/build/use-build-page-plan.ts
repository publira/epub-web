import { useClientMessages } from "#components/i18n/client-messages";
import { isBuildAsset } from "#lib/build";
import type { BuildEntry } from "#lib/build";
import { getBuildPagePreviews, getBuildPageRanges } from "#lib/build-viewport";
import type { BuildPageRange, BuildPageSettings } from "#lib/build-viewport";
import type { AppIntl } from "#lib/i18n";

import type { BuildEntryPreview } from "./image-preview-cards";
import { useBuildImagePreviews } from "./use-build-image-previews";
import { useBuildThumbnails } from "./use-build-thumbnails";

/** One-based positions among the images. A blank page has none of its own. */
const getImageNumbers = (entries: readonly BuildEntry[]) => {
  let count = 0;
  return entries.map((entry) => {
    count += isBuildAsset(entry) ? 1 : 0;
    return count;
  });
};

/**
 * The pages every input becomes, shared by the page list, the viewer, and the
 * cover and chapter controls, so they all name the same EPUB pages.
 */
export const useBuildPagePlan = (
  entries: BuildEntry[],
  settings: BuildPageSettings
) => {
  const t = useClientMessages("build.pageEdits");
  const imagePreviews = useBuildImagePreviews(entries);
  const thumbnails = useBuildThumbnails(imagePreviews);
  const previewsById = new Map(
    imagePreviews.map((preview) => [preview.id, preview])
  );
  const previews = entries.map((entry): BuildEntryPreview => {
    if (!isBuildAsset(entry)) {
      return { ...entry, name: t("blank") };
    }
    return (
      previewsById.get(entry.id) ?? {
        ...entry,
        index: -1,
        lastModified: entry.file.lastModified,
        name: entry.file.name,
        url: "",
      }
    );
  });
  const images = previews.map(({ file }) =>
    file ? thumbnails.get(file)?.dimensions : null
  );
  const pages = getBuildPagePreviews(
    previews.map(({ file, options }, index) => ({
      blank: !file,
      dimensions: images[index]?.original ?? null,
      options,
    })),
    settings
  );
  const ranges = getBuildPageRanges(pages);
  const rangesById = new Map(entries.map(({ id }, i) => [id, ranges[i]]));
  const imageNumbers = getImageNumbers(entries);
  return {
    blankCount: previews.filter(({ file }) => !file).length,
    imageCount: imageNumbers.at(-1) ?? 0,
    imageNumbers,
    images,
    /** The number of EPUB pages, once those of every input are known. */
    pageCount: ranges.at(-1)?.last,
    pages,
    previews,
    rangesById,
    /** The number of images that become two pages, among those already read. */
    splitCount: pages.filter((inputPages) => inputPages?.length === 2).length,
    thumbnails,
  };
};

export type BuildPagePlan = ReturnType<typeof useBuildPagePlan>;

export const formatEpubPages = (
  t: AppIntl["t"],
  { first, last }: BuildPageRange
): string =>
  first === last
    ? t("build.pageEdits.epubPage", { page: first })
    : t("build.pageEdits.epubPages", { first, last });
