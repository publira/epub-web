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

export const buildSettingsSchema = z.object({
  direction: z.enum(["ltr", "rtl"]),
  imageQuality: z.object({
    format: z.enum(imageFormats),
    jpegQuality: z.string().nullable(),
    longEdge: z.string().nullable(),
    preset: z.enum(imagePresets),
  }),
  layout: z.enum(["pre-paginated", "reflowable"]),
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
  profile: "none",
  splitPolicy: "auto",
  spread: "right",
  viewport: { height: "", mode: "auto", normalizeRaster: false, width: "" },
};
