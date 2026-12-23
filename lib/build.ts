import type { AppConfig } from "./config";
import { formatMiBFromBytes } from "./format";
import { localized } from "./i18n";
import type { LocalizedText } from "./i18n";
import type { UploadSource } from "./uploads";

/**
 * Orders relative paths naturally, one folder level at a time. Names that only
 * differ in case or leading zeros have a fixed order as well.
 */
export const compareBuildPaths = (a: string, b: string): number => {
  const left = a.split("/");
  const right = b.split("/");
  for (const [index, name] of left.entries()) {
    const other = right[index];
    if (other === undefined) {
      return 1;
    }
    if (name !== other) {
      return (
        name.localeCompare(other, undefined, {
          numeric: true,
          sensitivity: "base",
        }) || (name < other ? -1 : 1)
      );
    }
  }
  return left.length - right.length;
};

export const compareFilesByName = (a: UploadSource, b: UploadSource): number =>
  compareBuildPaths(a.name, b.name);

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
  /** Where an archive or a folder held the file, which orders it by name. */
  path?: string;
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

export const compareBuildAssetsByName = (a: BuildAsset, b: BuildAsset) =>
  compareBuildPaths(a.path ?? a.file.name, b.path ?? b.file.name);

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

/** A page list entry, or what is known of one before its file is read. */
export type BuildEntrySize = BuildBlank | { file: { size: number } };

/** Checks a whole page list, blank pages included, against the limits. */
export const validateBuildEntries = (
  entries: readonly BuildEntrySize[],
  options: Pick<AppConfig, "maxAssetBytes" | "maxPages" | "maxUploadMB">
): LocalizedText | null => {
  if (options.maxPages > 0 && entries.length > options.maxPages) {
    return localized("error.pageLimit.known", { max: options.maxPages });
  }

  const files = entries.flatMap((entry) =>
    "file" in entry ? [entry.file] : []
  );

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
