import type { AppConfig } from "./config";

export const imagePresets = [
  "original",
  "high",
  "standard",
  "lightweight",
  "custom",
] as const;
export const maxBuildRasterPixels = 2 ** 24;
export const imageFormats = ["auto", "png", "jpeg"] as const;

type ImagePreset = (typeof imagePresets)[number];
type ImageFormat = (typeof imageFormats)[number];

export interface ImageQualityValues {
  preset: ImagePreset;
  format: ImageFormat;
  longEdge: string | null;
  jpegQuality: string | null;
}

export type BuildImageQuality =
  | { preset: "original" }
  | {
      preset: Exclude<ImagePreset, "original">;
      format: ImageFormat;
      longEdge: number;
      jpegQuality: number;
    };

type ImageLimits = Pick<AppConfig, "maxImageLongEdge" | "maxImagePixels">;

const presets = {
  high: { jpegQuality: 92, longEdge: 2560 },
  lightweight: { jpegQuality: 65, longEdge: 1280 },
  standard: { jpegQuality: 82, longEdge: 1920 },
};

export const maxBuildQualityLongEdge = ({
  maxImageLongEdge,
  maxImagePixels,
}: ImageLimits): number =>
  Math.min(
    maxImageLongEdge || Infinity,
    maxImagePixels || Infinity,
    maxBuildRasterPixels
  );

export const defaultCustomImageQuality = (limits: ImageLimits) => ({
  jpegQuality: presets.standard.jpegQuality,
  longEdge: Math.min(
    presets.standard.longEdge,
    maxBuildQualityLongEdge(limits)
  ),
});

const parseInteger = (value: string, max: number): number | null => {
  if (!/^\d+$/u.test(value.trim())) {
    return null;
  }
  const number = Number(value);
  return number >= 1 && number <= max ? number : null;
};

export const getBuildImageQuality = (
  { preset, format, longEdge, jpegQuality }: ImageQualityValues,
  limits: ImageLimits
): BuildImageQuality | null => {
  if (preset === "original") {
    return { preset };
  }
  const maxEdge = maxBuildQualityLongEdge(limits);
  if (preset !== "custom") {
    return {
      format,
      jpegQuality: presets[preset].jpegQuality,
      longEdge: Math.min(presets[preset].longEdge, maxEdge),
      preset,
    };
  }

  const defaults = defaultCustomImageQuality(limits);
  const edge =
    longEdge === null ? defaults.longEdge : parseInteger(longEdge, maxEdge);
  const quality =
    format === "png" || jpegQuality === null
      ? defaults.jpegQuality
      : parseInteger(jpegQuality, 100);
  return edge === null || quality === null
    ? null
    : { format, jpegQuality: quality, longEdge: edge, preset };
};
