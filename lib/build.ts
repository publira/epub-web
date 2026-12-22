import type { AppConfig } from "./config";
import { formatMiBFromBytes } from "./format";
import { localized } from "./i18n";
import type { LocalizedText } from "./i18n";
import type { UploadSource } from "./uploads";

export const compareFilesByName = (a: UploadSource, b: UploadSource): number =>
  a.name.localeCompare(b.name, undefined, {
    numeric: true,
    sensitivity: "base",
  });

export const compareFilesByLastModified = (
  a: UploadSource,
  b: UploadSource
): number => a.lastModified - b.lastModified;

export type BuildSplitPolicy = "auto" | "keep";
export type BuildImageSplit = BuildSplitPolicy | "split";
export type BuildPlacement = "center" | "left" | "right";

export const buildRotations = [0, 90, 180, 270] as const;
export type BuildRotation = (typeof buildRotations)[number];
export const buildBackgroundPattern = /^#[0-9a-f]{6}$/iu;

export interface BuildPageOptions {
  background?: string;
  placement?: BuildPlacement | "auto";
}

export interface BuildImageOptions extends BuildPageOptions {
  rotation?: BuildRotation;
  split?: BuildImageSplit;
}

export interface BuildAsset {
  id: string;
  importKey?: string;
  file: UploadSource;
  options: BuildImageOptions;
}

export interface BuildBlank {
  id: string;
  options: BuildPageOptions;
}

export type BuildEntry = BuildAsset | BuildBlank;

export const isBuildAsset = (entry: BuildEntry): entry is BuildAsset =>
  "file" in entry;

export const createBuildBlank = (): BuildBlank => ({
  id: crypto.getRandomValues(new Uint32Array(4)).join("-"),
  options: {},
});

export const createBuildAsset = (file: UploadSource): BuildAsset => ({
  file,
  ...createBuildBlank(),
});

export const isBuildImageFile = (file: File): boolean =>
  file.type.startsWith("image/") ||
  /\.(?<ext>png|jpe?g|gif|webp|avif|bmp|svg)$/iu.test(file.name);

export const getBuildBlankPages = (entries: BuildEntry[]) => {
  let beforeImage = 0;
  return entries.flatMap((entry) => {
    if (isBuildAsset(entry)) {
      beforeImage += 1;
      return [];
    }
    return [{ ...entry.options, before_image: beforeImage }];
  });
};

/** Checks a whole page list, blank pages included, against the limits. */
export const validateBuildEntries = (
  entries: BuildEntry[],
  options: Pick<AppConfig, "maxAssetBytes" | "maxPages" | "maxUploadMB">
): LocalizedText | null => {
  if (options.maxPages > 0 && entries.length > options.maxPages) {
    return localized("error.pageLimit.known", { max: options.maxPages });
  }

  const files = entries.filter(isBuildAsset).map(({ file }) => file);

  if (options.maxUploadMB > 0) {
    const maxUploadBytes = options.maxUploadMB * 1024 * 1024;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > maxUploadBytes) {
      return localized("error.requestTooLarge.known", {
        size: options.maxUploadMB,
      });
    }
  }

  if (options.maxAssetBytes > 0) {
    const oversized = files.find((file) => file.size > options.maxAssetBytes);
    if (oversized) {
      return ({ locale, t }) =>
        t("error.assetSizeLimit.known", {
          size: formatMiBFromBytes(locale, options.maxAssetBytes),
        });
    }
  }

  return null;
};
