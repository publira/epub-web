import * as z from "zod";

import {
  getBuildImageQuality,
  maxBuildQualityLongEdge,
  maxBuildRasterPixels,
} from "./build-quality";
import {
  buildSettingsSchema,
  defaultBuildSettings,
  hasFixedLayout,
} from "./build-settings";
import type { BuildSettings } from "./build-settings";
import { parseViewportDimensions } from "./build-viewport";
import type { AppConfig } from "./config";
import { getResizedImageDimensions } from "./image";

export const buildPresetsKey = "epub-web.build-presets";
const presetsChanged = "epub-web:build-presets-changed";
export const maxPresetNameLength = 80;
const version = 1;

const defaults = defaultBuildSettings;
const fields = buildSettingsSchema.shape;
const unlimited = { maxImageLongEdge: 0, maxImagePixels: 0 };
const viewportSchema = fields.viewport.transform((value, ctx) => {
  if (value.mode === "manual") {
    const dimensions = parseViewportDimensions(value.width, value.height);
    if (!dimensions) {
      ctx.addIssue({ code: "custom", message: "Invalid viewport dimensions" });
      return z.NEVER;
    }
    return {
      ...value,
      height: String(dimensions.height),
      width: String(dimensions.width),
    };
  }
  return {
    ...defaults.viewport,
    mode: value.mode,
    normalizeRaster: value.mode === "auto" && value.normalizeRaster,
  };
});

const imageQualitySchema = fields.imageQuality.transform((value, ctx) => {
  const quality = getBuildImageQuality(value, unlimited);
  if (!quality) {
    ctx.addIssue({ code: "custom", message: "Invalid image quality" });
    return z.NEVER;
  }
  if (quality.preset === "original") {
    return defaults.imageQuality;
  }
  return {
    format: quality.format,
    jpegQuality:
      quality.preset === "custom" &&
      quality.format !== "png" &&
      value.jpegQuality !== null
        ? String(quality.jpegQuality)
        : null,
    longEdge:
      quality.preset === "custom" && value.longEdge !== null
        ? String(quality.longEdge)
        : null,
    preset: quality.preset,
  };
});

const presetSettingsSchema = buildSettingsSchema.extend({
  imageQuality: imageQualitySchema,
  viewport: viewportSchema,
});

// Migrate older or unsupported fields independently so the other choices
// remain reusable. Never rewrite an envelope from an unsupported version.
const compatibleSettingsSchema = presetSettingsSchema.extend({
  direction: fields.direction.catch(defaults.direction),
  imageQuality: imageQualitySchema.catch(defaults.imageQuality),
  layout: fields.layout.catch(defaults.layout),
  outputFormat: fields.outputFormat.catch(defaults.outputFormat),
  profile: fields.profile.catch(defaults.profile),
  splitPolicy: fields.splitPolicy.catch(defaults.splitPolicy),
  spread: fields.spread.catch(defaults.spread),
  viewport: viewportSchema.catch(defaults.viewport),
});

const nameSchema = z.string().trim().min(1).max(maxPresetNameLength);
const presetSchema = z.object({
  name: nameSchema,
  settings: z.record(z.string(), z.unknown()),
});
const collectionSchema = z.object({
  presets: z.array(z.unknown()),
  version: z.literal(version),
});

interface PresetEntry {
  name: string;
  settings: BuildSettings;
}

export interface BuildPreset extends PresetEntry {
  adjusted: boolean;
}

export const captureBuildPreset = (
  values: BuildSettings
): BuildSettings | null => {
  const parsed = presetSettingsSchema.safeParse({
    ...values,
    viewport: hasFixedLayout(values) ? values.viewport : defaults.viewport,
  });
  return parsed.success ? parsed.data : null;
};

type ImageLimits = Pick<AppConfig, "maxImageLongEdge" | "maxImagePixels">;

const limitPresetQuality = (
  quality: BuildSettings["imageQuality"],
  limits: ImageLimits
) => {
  const maxEdge = maxBuildQualityLongEdge(limits);
  return quality.preset === "custom" && Number(quality.longEdge) > maxEdge
    ? { ...quality, longEdge: String(maxEdge) }
    : quality;
};

const limitPresetViewport = (
  { imageQuality, layout, outputFormat, viewport }: BuildSettings,
  limits: ImageLimits
) => {
  if (
    !hasFixedLayout({ layout, outputFormat }) ||
    viewport.mode !== "manual" ||
    !viewport.normalizeRaster
  ) {
    return viewport;
  }

  const dimensions = parseViewportDimensions(viewport.width, viewport.height);
  if (!dimensions) {
    return viewport;
  }
  const quality = getBuildImageQuality(imageQuality, limits);
  const { width, height } = getResizedImageDimensions(
    dimensions,
    quality && quality.preset !== "original" ? quality.longEdge : 0
  );
  const maxPixels = Math.min(
    maxBuildRasterPixels,
    limits.maxImagePixels || Infinity
  );
  const maxEdge = limits.maxImageLongEdge || Infinity;
  return width * height > maxPixels || Math.max(width, height) > maxEdge
    ? { ...viewport, normalizeRaster: false }
    : viewport;
};

export const applyBuildPresetLimits = (
  preset: BuildPreset,
  limits: ImageLimits
): BuildPreset => {
  const imageQuality = limitPresetQuality(preset.settings.imageQuality, limits);
  const settings = { ...preset.settings, imageQuality };
  const viewport = limitPresetViewport(settings, limits);

  return {
    ...preset,
    adjusted:
      preset.adjusted ||
      imageQuality !== preset.settings.imageQuality ||
      viewport !== settings.viewport,
    settings: { ...settings, viewport },
  };
};

const inaccessible = Symbol("inaccessible");

export const readPresetStorage = () => {
  try {
    return window.localStorage.getItem(buildPresetsKey);
  } catch {
    return inaccessible;
  }
};

export const decodeBuildPresets = (
  raw: ReturnType<typeof readPresetStorage>
): BuildPreset[] | null => {
  if (raw === null) {
    return [];
  }
  if (raw === inaccessible) {
    return null;
  }
  try {
    const collection = collectionSchema.safeParse(JSON.parse(raw));
    if (!collection.success) {
      return null;
    }

    const presets = new Map<string, BuildPreset>();
    for (const entry of collection.data.presets) {
      const parsed = presetSchema.safeParse(entry);
      if (!parsed.success || presets.has(parsed.data.name)) {
        continue;
      }
      const { name, settings } = parsed.data;
      const captured = presetSettingsSchema.safeParse(settings);
      presets.set(name, {
        adjusted: !captured.success,
        name,
        settings: captured.success
          ? captured.data
          : compatibleSettingsSchema.parse(settings),
      });
    }
    return [...presets.values()];
  } catch {
    return null;
  }
};

export const subscribePresetStorage = (notify: () => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === buildPresetsKey || event.key === null) {
      notify();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(presetsChanged, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(presetsChanged, notify);
  };
};

type PresetChange =
  | { type: "save"; name: string; settings: BuildSettings; previous?: string }
  | { type: "delete"; name: string };

export const changeBuildPresets = (change: PresetChange) => {
  const presets = decodeBuildPresets(readPresetStorage());
  if (!presets) {
    return "storageError";
  }

  const { name } = change;
  const target = change.type === "delete" ? name : change.previous;
  const index = presets.findIndex((preset) => preset.name === target);
  if (target !== undefined && index === -1) {
    return "missing";
  }
  const entries: PresetEntry[] = presets.map(
    ({ name: savedName, settings }) => ({
      name: savedName,
      settings,
    })
  );
  if (change.type === "delete") {
    entries.splice(index, 1);
  } else {
    if (!nameSchema.safeParse(name).success || name !== name.trim()) {
      return "invalidName";
    }
    if (name !== target && entries.some((preset) => preset.name === name)) {
      return "duplicate";
    }
    const settings = captureBuildPreset(change.settings);
    if (!settings) {
      return "invalidSettings";
    }
    entries.splice(
      index === -1 ? entries.length : index,
      index === -1 ? 0 : 1,
      {
        name,
        settings,
      }
    );
  }

  try {
    window.localStorage.setItem(
      buildPresetsKey,
      JSON.stringify({ presets: entries, version })
    );
  } catch {
    return "storageError";
  }
  window.dispatchEvent(new Event(presetsChanged));
  return "ok";
};
