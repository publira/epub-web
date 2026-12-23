import * as z from "zod";

import { buildProfileSchema } from "./build-profile";
import { imageFormats, imagePresets } from "./build-quality";

export const viewportValuesSchema = z.object({
  height: z.string(),
  mode: z.enum(["original", "auto", "manual"]),
  normalizeRaster: z.boolean(),
  width: z.string(),
});

export type ViewportValues = z.infer<typeof viewportValuesSchema>;

export const buildOutputFormats = ["epub", "cbz"] as const;

export type BuildOutputFormat = (typeof buildOutputFormats)[number];

/** The names of the formats, which are the same in every language. */
export const buildOutputFormatNames: Record<BuildOutputFormat, string> = {
  cbz: "CBZ",
  epub: "EPUB",
};

export const buildSettingsSchema = z.object({
  direction: z.enum(["ltr", "rtl"]),
  imageQuality: z.object({
    format: z.enum(imageFormats),
    jpegQuality: z.string().nullable(),
    longEdge: z.string().nullable(),
    preset: z.enum(imagePresets),
  }),
  layout: z.enum(["pre-paginated", "reflowable"]),
  // Drafts and presets saved before the choice existed made an EPUB.
  outputFormat: z.enum(buildOutputFormats).default("epub"),
  profile: buildProfileSchema,
  splitPolicy: z.enum(["auto", "keep"]),
  spread: z.enum(["left", "center", "right"]),
  viewport: viewportValuesSchema,
});

export type BuildSettings = z.infer<typeof buildSettingsSchema>;

export const defaultBuildSettings: BuildSettings = {
  direction: "rtl",
  imageQuality: {
    format: "auto",
    jpegQuality: null,
    longEdge: null,
    preset: "original",
  },
  layout: "pre-paginated",
  outputFormat: "epub",
  profile: "none",
  splitPolicy: "auto",
  spread: "right",
  viewport: { height: "", mode: "auto", normalizeRaster: false, width: "" },
};

/** A CBZ holds images alone, so the reflowable layout only applies to EPUB. */
export const hasFixedLayout = ({
  layout,
  outputFormat,
}: Pick<BuildSettings, "layout" | "outputFormat">) =>
  outputFormat === "cbz" || layout === "pre-paginated";
