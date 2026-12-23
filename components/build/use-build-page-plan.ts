import { useClientMessages } from "#components/i18n/client-messages";
import { isBuildAsset } from "#lib/build";
import type { BuildEntry } from "#lib/build";
import { buildOutputFormatNames } from "#lib/build-settings";
import type { BuildOutputFormat } from "#lib/build-settings";
import { getBuildPagePreviews, getBuildPageRanges } from "#lib/build-viewport";
import type { BuildPageRange, BuildPageSettings } from "#lib/build-viewport";
import type { AppIntl } from "#lib/i18n";

import type { BuildEntryPreview } from "./image-preview-cards";
import { useBuildImagePreviews } from "./use-build-image-previews";
import { useBuildThumbnails } from "./use-build-thumbnails";

/** The pages of an input in the output, which `format` names. */
export type BuildOutputPages = BuildPageRange & { format: string };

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
 * cover and chapter controls, so they all name the same output pages.
 */
export const useBuildPagePlan = (
  entries: BuildEntry[],
  settings: BuildPageSettings,
  outputFormat: BuildOutputFormat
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
  const format = buildOutputFormatNames[outputFormat];
  const rangesById = new Map(
    entries.map(({ id }, i): [string, BuildOutputPages | null] => {
      const range = ranges[i];
      return [id, range && { ...range, format }];
    })
  );
  const imageNumbers = getImageNumbers(entries);
  return {
    /** The name of the output format. */
    format,
    blankCount: previews.filter(({ file }) => !file).length,
    imageCount: imageNumbers.at(-1) ?? 0,
    imageNumbers,
    images,
    /** The number of output pages, once those of every input are known. */
    pageCount: ranges.at(-1)?.last,
    outputFormat,
    pages,
    previews,
    rangesById,
    /** The number of images that become two pages, among those already read. */
    splitCount: pages.filter((inputPages) => inputPages?.length === 2).length,
    thumbnails,
  };
};

export type BuildPagePlan = ReturnType<typeof useBuildPagePlan>;

export const formatOutputPages = (
  t: AppIntl["t"],
  { first, format, last }: BuildOutputPages
): string =>
  first === last
    ? t("build.pageEdits.outputPage", { format, page: first })
    : t("build.pageEdits.outputPages", { first, format, last });
