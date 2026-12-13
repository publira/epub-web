import * as z from "zod";

export const publicationProfiles = ["ebpaj", "kadokawa", "kindle"] as const;
const profileSchema = z.enum(publicationProfiles);
export const buildProfileSchema = z.enum(["none", ...publicationProfiles]);

export type BuildProfile = z.infer<typeof buildProfileSchema>;
export type PublicationProfile = z.infer<typeof profileSchema>;

export const buildProfileReportSchema = z.object({
  findings: z.array(
    z.object({
      code: z.enum([
        "assetPath",
        "imageName",
        "imagePixels",
        "imageSize",
        "imageUnchecked",
        "other",
        "progressiveJPEG",
        "xhtmlSize",
      ]),
      count: z.int().positive(),
      path: z.string().optional(),
      severity: z.enum(["error", "warning"]),
    })
  ),
  profile: profileSchema,
});

export type BuildProfileReport = z.infer<typeof buildProfileReportSchema>;
