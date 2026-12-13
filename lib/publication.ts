import * as z from "zod";

export const extractMetadataSchema = z.object({
  contributors: z.array(z.string()).max(16).optional(),
  creators: z
    .array(z.object({ fileAs: z.string().optional(), name: z.string() }))
    .max(16)
    .optional(),
  descriptions: z.array(z.string()).max(16).optional(),
  identifier: z.string().optional(),
  language: z.string().max(255).optional(),
  layout: z.enum(["pre-paginated", "reflowable", "unknown"]),
  omitted: z.boolean().optional(),
  publicationDate: z.string().optional(),
  publishers: z.array(z.string()).max(16).optional(),
  renditionOrientation: z.enum(["auto", "landscape", "portrait"]).optional(),
  renditionSpread: z
    .enum(["auto", "both", "landscape", "none", "portrait"])
    .optional(),
  rights: z.array(z.string()).max(16).optional(),
  subjects: z.array(z.string()).max(16).optional(),
  title: z.string().max(4096).optional(),
  titleFileAs: z.string().optional(),
});

export const extractedPageSchema = z.object({
  cover: z.boolean().optional(),
  placement: z.enum(["center", "left", "right"]).optional(),
  viewport: z
    .object({
      height: z.int().positive().max(2_147_483_647),
      width: z.int().positive().max(2_147_483_647),
    })
    .optional(),
});

export type ExtractMetadata = z.infer<typeof extractMetadataSchema>;
export type ExtractedPage = z.infer<typeof extractedPageSchema>;
export type BuildMetadata = Omit<
  ExtractMetadata,
  "language" | "layout" | "omitted" | "title"
>;
