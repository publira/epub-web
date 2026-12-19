import type { Locale } from "#locales";

import { getBuildBlankPages, isBuildAsset } from "./build";
import type { ChapterEntry } from "./build-chapters";
import { getBuildMetadata } from "./build-draft";
import type { getEmptyBuildValues } from "./build-draft";
import type { BuildImageQuality } from "./build-quality";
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
  value: ReturnType<typeof getEmptyBuildValues>,
  {
    chapters,
    locale,
    quality,
    supportedLanguages,
    viewport,
  }: BuildPayloadOptions
): BuildMutationParams => {
  const assets = value.buildAssets.filter(isBuildAsset);
  const coverIndex = assets.findIndex(({ id }) => id === value.coverAssetId);
  const cover = value.cover && (!value.coverAssetId || coverIndex !== -1);
  const metadata = getBuildMetadata(value.metadata, value.authors);
  const imageOptions = assets.map(({ options }) => options);
  const blankPages = getBuildBlankPages(value.buildAssets);
  return {
    authors: value.authors
      .map(({ value: author }) => author.trim())
      .filter((name) => name.length > 0),
    ...(blankPages.length > 0 && { blankPages }),
    ...(chapters.length > 0 && { chapters }),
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
    language: value.language || resolveEpubLanguage(locale, supportedLanguages),
    layout: value.layout,
    ...(value.profile !== "none" && { profile: value.profile }),
    quality,
    spread: value.spread,
    ...(value.splitPolicy !== "auto" && { splitPolicy: value.splitPolicy }),
    title: value.title.trim(),
    ...(value.layout === "pre-paginated" && { viewport }),
  };
};
