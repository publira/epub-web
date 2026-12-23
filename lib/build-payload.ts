import type { Locale } from "#locales";

import { getBuildBlankPages, isBuildAsset } from "./build";
import type { ChapterEntry } from "./build-chapters";
import { getBuildMetadata } from "./build-draft";
import type { BuildValues } from "./build-draft";
import type { BuildImageQuality } from "./build-quality";
import { hasFixedLayout } from "./build-settings";
import type { BuildViewport } from "./build-viewport";
import { resolveEpubLanguage } from "./i18n";
import type { BuildMutationParams } from "./mutations";

interface BuildPayloadOptions {
  chapters: ChapterEntry[];
  locale: Locale;
  quality: BuildImageQuality;
  supportedLanguages: string[];
  viewport: BuildViewport;
}

export const getBuildPayload = (
  value: BuildValues,
  {
    chapters,
    locale,
    quality,
    supportedLanguages,
    viewport,
  }: BuildPayloadOptions
): BuildMutationParams => {
  const isCBZ = value.outputFormat === "cbz";
  const assets = value.buildAssets.filter(isBuildAsset);
  const coverIndex = assets.findIndex(({ id }) => id === value.coverAssetId);
  const cover = value.cover && (!value.coverAssetId || coverIndex !== -1);
  const metadata = isCBZ
    ? undefined
    : getBuildMetadata(value.metadata, value.authors);
  const defaultLanguage = resolveEpubLanguage(locale, supportedLanguages);
  const imageOptions = assets.map(({ options }) => options);
  const blankPages = getBuildBlankPages(value.buildAssets);
  // A CBZ has no place for the publication details of an EPUB, and hidden
  // values of theirs must not fail its build.
  return {
    ...(isCBZ && { outputFormat: value.outputFormat }),
    authors: isCBZ
      ? []
      : value.authors
          .map(({ value: author }) => author.trim())
          .filter((name) => name.length > 0),
    ...(blankPages.length > 0 && { blankPages }),
    ...(!isCBZ && chapters.length > 0 && { chapters }),
    cover,
    ...(cover && coverIndex !== -1 && { cover_index: coverIndex }),
    ...(metadata && { metadata }),
    direction: value.direction,
    files: assets.map(({ file }) => file),
    ...(imageOptions.some(
      ({ split, placement, rotation, background }) =>
        rotation ||
        background ||
        (split && split !== "auto") ||
        (placement && placement !== "auto")
    ) && { imageOptions }),
    language: isCBZ ? defaultLanguage : value.language || defaultLanguage,
    layout: isCBZ ? "pre-paginated" : value.layout,
    ...(!isCBZ && value.profile !== "none" && { profile: value.profile }),
    quality,
    spread: value.spread,
    ...(value.splitPolicy !== "auto" && { splitPolicy: value.splitPolicy }),
    title: value.title.trim(),
    ...(hasFixedLayout(value) && { viewport }),
  };
};
