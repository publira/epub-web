import * as z from "zod";

import { extractMetadataSchema, extractedPageSchema } from "./publication";

const dimensions = extractedPageSchema.shape.viewport.unwrap();

export const inspectionSchema = z.object({
  findings: z
    .array(
      z.object({
        code: z.enum([
          "archive",
          "archiveLimit",
          "aspectMismatch",
          "aspectUnchecked",
          "checksUnavailable",
          "container",
          "duplicateManifest",
          "externalManifestItem",
          "imageFormatUnchecked",
          "imageHeader",
          "imageHeaderUnchecked",
          "imageLimits",
          "imageTypeMismatch",
          "invalidDirection",
          "invalidViewport",
          "kindleImageSize",
          "kindleProgressive",
          "kindleProgressiveUnchecked",
          "kindleWarning",
          "kindleXHTMLSize",
          "manifestAsset",
          "mimetype",
          "missingCover",
          "missingMetadata",
          "mixedViewports",
          "navigation",
          "noSpineImages",
          "package",
          "packageWarning",
          "spine",
          "spineImagesUnchecked",
          "viewportUnchecked",
          "webp",
        ]),
        location: z.string().max(256).optional(),
        page: z.int().positive().optional(),
        severity: z.enum(["error", "warning", "info"]),
      })
    )
    .max(128),
  omittedFindings: z.int().nonnegative(),
  summary: extractMetadataSchema
    .extend({
      cover: z.string().max(256).optional(),
      direction: z.enum(["default", "ltr", "rtl"]),
      imageCount: z.int().nonnegative(),
      images: z
        .array(
          z.object({
            dimensions: dimensions.optional(),
            format: z.string().max(16).optional(),
            mimeType: z.string().max(256),
            path: z.string().max(256),
          })
        )
        .max(128),
      omittedViewports: z.int().nonnegative(),
      spineCount: z.int().nonnegative(),
      spineImageCount: z.int().nonnegative().optional(),
      viewports: z
        .array(dimensions.extend({ pages: z.int().positive() }))
        .max(128),
    })
    .optional(),
  version: z.string().max(256),
});

export type Inspection = z.infer<typeof inspectionSchema>;
