import * as z from "zod";

import type {
  BuildImageOptions,
  BuildSplitPolicy,
  getBuildBlankPages,
} from "./build";
import { chapterEntriesSchema } from "./build-chapters";
import type { ChapterEntry } from "./build-chapters";
import { buildProfileReportSchema } from "./build-profile";
import type { BuildProfileReport, PublicationProfile } from "./build-profile";
import type { BuildImageQuality } from "./build-quality";
import type { BuildOutputFormat } from "./build-settings";
import type { BuildViewport } from "./build-viewport";
import type { AppConfig } from "./config";
import { formatMiBFromBytes, formatSecondsFromMs } from "./format";
import type { AppIntl, LocalizedText, MessageKey } from "./i18n";
import { imageMimeTypes } from "./image";
import { inspectionSchema } from "./inspection";
import type { Inspection } from "./inspection";
import { extractMetadataSchema, extractedPageSchema } from "./publication";
import type {
  BuildMetadata,
  ExtractMetadata,
  ExtractedPage,
} from "./publication";
import type { StoredImage, UploadRefs, UploadSource } from "./uploads";
import { parseFilename } from "./utils";
import { unzipAsync } from "./zip";

export type ExtractedImage = {
  name: string;
  mimeType: string;
  url: string;
  page?: ExtractedPage;
  /** Original extraction index when draft recovery removes an image. */
  sourceIndex?: number;
} & ({ blob: Blob } | { source: StoredImage });

const parseExtractImageMimeTypes = (
  encodedMimeTypes: string | null
): Record<string, string> => {
  if (!encodedMimeTypes) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(encodedMimeTypes));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }

    const mimeTypes: Record<string, string> = {};
    for (const [path, mimeType] of Object.entries(parsed)) {
      if (
        typeof mimeType === "string" &&
        mimeType.toLowerCase().startsWith("image/")
      ) {
        mimeTypes[path] = mimeType;
      }
    }
    return mimeTypes;
  } catch {
    return {};
  }
};

const getExtractedImageMimeType = (
  path: string,
  extractedImageMimeTypes: Record<string, string>
): string | undefined => {
  const extension = path.split(".").pop()?.toLowerCase();
  return (
    extractedImageMimeTypes[path] ??
    (extension === undefined ? undefined : imageMimeTypes[extension])
  );
};

const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
});

const archiveDownloadSchema = z.object({
  filename: z.string().min(1),
  url: z.url({ protocol: /^https?$/u }),
});

const buildDownloadSchema = archiveDownloadSchema.extend({
  asset: z.uuid().optional(),
  project: z.uuid().optional(),
  size: z.int().positive(),
});

export class ApiError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

type ExtractMutationParams =
  | { file: File; uploads?: undefined }
  | { file: UploadSource; uploads: UploadRefs };

export interface BuildMutationParams {
  /** An EPUB when left out. */
  outputFormat?: BuildOutputFormat;
  title: string;
  authors: string[];
  direction: string;
  layout?: string;
  spread: string;
  language: string;
  cover: boolean;
  cover_index?: number;
  chapters?: ChapterEntry[];
  metadata?: BuildMetadata;
  files: UploadSource[];
  splitPolicy?: BuildSplitPolicy;
  imageOptions?: BuildImageOptions[];
  blankPages?: ReturnType<typeof getBuildBlankPages>;
  viewport?: BuildViewport;
  quality?: BuildImageQuality;
  profile?: PublicationProfile;
  uploads?: UploadRefs;
}

const isPositive = (value: number | undefined): value is number =>
  value !== undefined && value > 0;

const apiErrorMessageResolvers: Record<
  string,
  (intl: AppIntl, config: Partial<AppConfig>) => string
> = {
  asset_size_limit_exceeded: (intl, { maxAssetBytes }) =>
    isPositive(maxAssetBytes)
      ? intl.t("error.assetSizeLimit.known", {
          size: formatMiBFromBytes(intl.locale, maxAssetBytes),
        })
      : intl.t("error.assetSizeLimit.unknown"),
  build_failed: (intl) => intl.t("error.buildFailed"),
  conversion_busy: (intl) => intl.t("error.conversionBusy"),
  extract_failed: (intl) => intl.t("error.extractFailed"),
  inspect_failed: (intl) => intl.t("inspection.failed"),
  extract_images_failed: (intl) => intl.t("error.extractFailed"),
  image_long_edge_limit_exceeded: (intl, { maxImageLongEdge }) =>
    isPositive(maxImageLongEdge)
      ? intl.t("error.imageLongEdgeLimit.known", { max: maxImageLongEdge })
      : intl.t("error.imageLongEdgeLimit.unknown"),
  image_pixels_limit_exceeded: (intl, { maxImagePixels }) =>
    isPositive(maxImagePixels)
      ? intl.t("error.imagePixelsLimit.known", { max: maxImagePixels })
      : intl.t("error.imagePixelsLimit.unknown"),
  invalid_epub: (intl) => intl.t("error.invalidEpub"),
  invalid_image: (intl) => intl.t("error.invalidImage"),
  invalid_profile: (intl) => intl.t("build.profile.invalid"),
  invalid_metadata: (intl) => intl.t("build.metadata.invalid"),
  invalid_chapters: (intl) => intl.t("build.chapters.invalid"),
  invalid_language: (intl) => intl.t("error.invalidLanguage"),
  invalid_output_format: (intl) => intl.t("build.outputFormat.invalid"),
  invalid_layout: (intl) => intl.t("error.invalidLayout"),
  invalid_raster_mode: (intl) => intl.t("build.viewport.invalidRasterMode"),
  invalid_image_quality: (intl) => intl.t("build.imageQuality.invalid"),
  invalid_image_options: (intl) => intl.t("build.imageOptions.invalid"),
  invalid_split_policy: (intl) => intl.t("build.imageOptions.invalidPolicy"),
  invalid_spread: (intl) => intl.t("error.invalidSpread"),
  invalid_viewport_dimensions: (intl) =>
    intl.t("build.viewport.invalidDimensions"),
  invalid_viewport_mode: (intl) => intl.t("build.viewport.invalidMode"),
  missing_epub_file: (intl) => intl.t("error.missingEpubFile"),
  network_error: (intl) => intl.t("error.network"),
  no_images_found: (intl) => intl.t("error.noImagesFound"),
  no_images_provided: (intl) => intl.t("error.noImagesProvided"),
  open_image_failed: (intl) => intl.t("error.openImageFailed"),
  page_limit_exceeded: (intl, { maxPages }) =>
    isPositive(maxPages)
      ? intl.t("error.pageLimit.known", { max: maxPages })
      : intl.t("error.pageLimit.unknown"),
  read_epub_size_failed: (intl) => intl.t("error.readEpubSizeFailed"),
  request_timeout: (intl, { requestTimeoutMs }) =>
    isPositive(requestTimeoutMs)
      ? intl.t("error.requestTimeout.known", {
          label: formatSecondsFromMs(intl.locale, requestTimeoutMs),
          seconds: requestTimeoutMs / 1000,
        })
      : intl.t("error.requestTimeout.unknown"),
  request_too_large: (intl, { maxUploadMB }) =>
    isPositive(maxUploadMB)
      ? intl.t("error.requestTooLarge.known", { size: maxUploadMB })
      : intl.t("error.requestTooLarge.unknown"),
  unzip_failed: (intl) => intl.t("error.unzipFailed"),
  upload_busy: (intl) => intl.t("upload.busy"),
  upload_decryption_failed: (intl) => intl.t("upload.decryptionFailed"),
  upload_incomplete: (intl) => intl.t("upload.incomplete"),
  upload_key_unavailable: (intl) => intl.t("upload.keyUnavailable"),
  upload_not_found: (intl) => intl.t("upload.missing"),
  upload_project_limit: (intl) => intl.t("upload.projectLimit"),
  upload_quota_exceeded: (intl) => intl.t("upload.quota"),
  upload_rate_limit: (intl) => intl.t("upload.rate"),
  upload_request_limit: (intl) => intl.t("upload.requestLimit"),
  upload_session_expired: (intl) => intl.t("upload.expired"),
  upload_unavailable: (intl) => intl.t("upload.unavailable"),
  invalid_upload_request: (intl) => intl.t("upload.invalid"),
};

export const toApiError = async (
  res: Response,
  fallbackCode: string,
  fallbackMessage: string
): Promise<ApiError> => {
  try {
    const payload = apiErrorSchema.parse(await res.json());
    return new ApiError(payload.code, payload.message);
  } catch {
    return new ApiError(fallbackCode, fallbackMessage);
  }
};

export const getApiErrorMessage =
  (
    error: unknown,
    defaultMessageKey: MessageKey,
    config?: AppConfig
  ): LocalizedText =>
  (intl) => {
    if (error instanceof ApiError) {
      const resolver = apiErrorMessageResolvers[error.code];
      if (resolver) {
        return resolver(intl, config ?? {});
      }

      return error.message || intl.t(defaultMessageKey);
    }

    if (error instanceof Error && error.message) {
      return error.message;
    }

    return intl.t(defaultMessageKey);
  };

const sendConversion = async (path: string, body: FormData | object) => {
  try {
    return await fetch(
      path,
      body instanceof FormData
        ? {
            body,
            method: "POST",
          }
        : {
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json" },
            method: "POST",
          }
    );
  } catch {
    throw new ApiError("network_error", "Could not connect to the server.");
  }
};

const buildViewportFields = (viewport: BuildViewport | undefined) => {
  if (!viewport) {
    return {};
  }
  return {
    ...(viewport.normalizeRaster && { normalize_raster: true }),
    viewport: viewport.mode,
    ...(viewport.mode === "manual" && {
      viewport_width: String(viewport.dimensions.width),
      viewport_height: String(viewport.dimensions.height),
    }),
  };
};

const buildQualityFields = (quality: BuildImageQuality | undefined) => {
  if (!quality || quality.preset === "original") {
    return {};
  }
  return {
    image_format: quality.format,
    image_preset: quality.preset,
    ...(quality.preset === "custom" && {
      image_jpeg_quality: String(quality.jpegQuality),
      image_max_long_edge: String(quality.longEdge),
    }),
  };
};

const buildFormData = (params: BuildMutationParams) => {
  const data = new FormData();
  if (params.outputFormat) {
    data.set("output_format", params.outputFormat);
  }
  data.set("title", params.title);
  data.set("direction", params.direction);
  if (params.layout !== undefined) {
    data.set("layout", params.layout);
  }
  data.set("spread", params.spread);
  data.set("language", params.language);
  if (params.cover) {
    data.set("cover", "true");
  }
  if (params.cover_index !== undefined) {
    data.set("cover_index", String(params.cover_index));
  }
  if (params.metadata !== undefined) {
    data.set("metadata", JSON.stringify(params.metadata));
  }
  if (params.chapters) {
    data.set("chapters", JSON.stringify(params.chapters));
  }
  for (const [name, value] of Object.entries({
    ...buildViewportFields(params.viewport),
    ...buildQualityFields(params.quality),
  })) {
    data.set(name, String(value));
  }
  if (params.profile) {
    data.set("profile", params.profile);
  }
  if (params.splitPolicy) {
    data.set("split_policy", params.splitPolicy);
  }
  if (params.imageOptions) {
    data.set("image_options", JSON.stringify(params.imageOptions));
  }
  if (params.blankPages?.length) {
    data.set("blank_pages", JSON.stringify(params.blankPages));
  }
  for (const author of params.authors) {
    data.append("authors", author);
  }
  for (const file of params.files) {
    if ("project" in file) {
      throw new ApiError("upload_unavailable", "");
    }
    data.append("images", file);
  }
  return data;
};

type BuildResult = (
  | { blob: Blob; filename: string }
  | z.infer<typeof buildDownloadSchema>
) & { profileReport?: BuildProfileReport };

export const buildMutationFn = async (
  params: BuildMutationParams
): Promise<BuildResult> => {
  const {
    outputFormat,
    uploads,
    viewport,
    quality,
    splitPolicy,
    imageOptions,
    blankPages,
    files,
    ...metadata
  } = params;
  const res = await sendConversion(
    "/api/build",
    uploads
      ? {
          ...metadata,
          ...buildViewportFields(viewport),
          ...buildQualityFields(quality),
          ...uploads,
          output_format: outputFormat,
          split_policy: splitPolicy,
          image_options: imageOptions,
          blank_pages: blankPages,
        }
      : buildFormData({
          ...metadata,
          files,
          blankPages,
          imageOptions,
          outputFormat,
          quality,
          splitPolicy,
          viewport,
        })
  );

  if (!res.ok) {
    throw await toApiError(res, "build_failed", "Failed to build the file.");
  }

  let profileReport: BuildProfileReport | undefined;
  if (params.profile) {
    try {
      const report = buildProfileReportSchema.parse(
        JSON.parse(res.headers.get("X-EPUB-Build-Profile") ?? "null")
      );
      if (report.profile === params.profile) {
        profileReport = report;
      }
    } catch {
      // Keep the EPUB available if the report header was stripped.
    }
  }
  const report = profileReport ? { profileReport } : {};

  if (uploads) {
    try {
      return { ...buildDownloadSchema.parse(await res.json()), ...report };
    } catch {
      throw new ApiError("build_failed", "");
    }
  }

  const blob = await res.blob();
  const filename = parseFilename(
    res.headers.get("Content-Disposition"),
    `${params.title || "Untitled"}.${outputFormat ?? "epub"}`
  );

  return { blob, filename, ...report };
};

export type ReadingDirection = "ltr" | "rtl";

export type ExtractResult = {
  chapters?: ChapterEntry[];
  images: ExtractedImage[];
  metadata?: ExtractMetadata;
  readingDirection: ReadingDirection;
  /** The name of the EPUB, kept after the form releases the file itself. */
  sourceName?: string;
  spreadStartIndex: number;
  title: string;
  zipFilename: string;
} & ({ zipBlob?: Blob } | { project: string; archive: string | null });

const mimeTypeSchema = z
  .string()
  .regex(/^image\//iu)
  .max(127);

const extractManifestPath = "epub-web.json";
const extractManifestSchema = z.object({
  chapters: chapterEntriesSchema.optional(),
  images: z
    .array(
      extractedPageSchema.extend({
        mimeType: mimeTypeSchema,
        path: z.string().min(1).max(1024),
      })
    )
    .max(2048),
  metadata: extractMetadataSchema,
  readingDirection: z.enum(["ltr", "rtl"]),
  spreadStartIndex: z.int().nonnegative(),
});

const directExtractSchema = archiveDownloadSchema.extend({
  archive: z.uuid(),
  chapters: chapterEntriesSchema.optional(),
  images: z
    .array(
      extractedPageSchema.extend({
        id: z.uuid(),
        mimeType: mimeTypeSchema,
        name: z.string().min(1).max(255),
        size: z.int().positive(),
      })
    )
    .min(1)
    .max(256),
  metadata: extractMetadataSchema.optional(),
  project: z.uuid(),
  readingDirection: z.enum(["ltr", "rtl"]),
  spreadStartIndex: z.int().nonnegative(),
  title: z.string().max(4096),
});

/** What the extracted images can be downloaded as. */
export const imageArchiveFormats = ["zip", "cbz"] as const;

export type ImageArchiveFormat = (typeof imageArchiveFormats)[number];

const extractDownloadPath = "/api/v1/uploads/download";

export const extractedAssetURL = (project: string, asset: string) =>
  storageAssetURL(project, asset);

export const storageAssetURL = (
  project: string,
  asset: string,
  kind?: "input" | "output"
) =>
  `${extractDownloadPath}?${new URLSearchParams({ asset, project, ...(kind && { kind }) })}`;

/**
 * Stores the images in an archive, in the order of their IDs. A ZIP keeps their
 * names, and a CBZ numbers them as pages. The title names the archive.
 */
export const downloadExtractedSelection = async (
  refs: UploadRefs,
  options: { format?: ImageArchiveFormat; title?: string } = {}
) => {
  const res = await sendConversion(extractDownloadPath, {
    ...refs,
    ...options,
  });
  if (!res.ok) {
    throw await toApiError(res, "extract_failed", "Failed to extract images.");
  }
  try {
    return archiveDownloadSchema.parse(await res.json());
  } catch {
    throw new ApiError("extract_failed", "");
  }
};

const epubFormData = (file: File, includeMetadata = false) => {
  const data = new FormData();
  data.set("epub", file);
  if (includeMetadata) {
    data.set("include_metadata", "1");
  }
  return data;
};

export const inspectMutationFn = async ({
  file,
  uploads,
}: ExtractMutationParams): Promise<Inspection> => {
  const response = await sendConversion(
    "/api/v1/inspect",
    uploads ?? epubFormData(file)
  );
  if (!response.ok) {
    throw await toApiError(response, "inspect_failed", "");
  }
  try {
    return inspectionSchema.parse(await response.json());
  } catch {
    throw new ApiError("inspect_failed", "");
  }
};

export const extractMutationFn = async (
  params: ExtractMutationParams
): Promise<ExtractResult> => {
  const res = await sendConversion(
    "/api/extract",
    params.uploads ?? epubFormData(params.file, true)
  );

  if (!res.ok) {
    throw await toApiError(res, "extract_failed", "Failed to extract images.");
  }

  if (params.uploads) {
    try {
      const result = directExtractSchema.parse(await res.json());
      const lastModified = Date.now();
      const images = result.images.map(
        ({ id, mimeType, name, size, ...page }) => {
          const url = extractedAssetURL(result.project, id);
          return {
            mimeType,
            name,
            page: result.metadata && page,
            source: {
              id,
              lastModified,
              name,
              project: result.project,
              size,
              type: mimeType,
              url,
            },
            url,
          };
        }
      );
      return {
        archive: result.archive,
        chapters: result.chapters,
        images,
        metadata: result.metadata,
        project: result.project,
        readingDirection: result.readingDirection,
        spreadStartIndex: Math.min(result.spreadStartIndex, images.length),
        title: result.title,
        zipFilename: result.filename,
      };
    } catch {
      throw new ApiError("extract_failed", "");
    }
  }

  const zipBlob = await res.blob();
  const zipFilename = parseFilename(
    res.headers.get("Content-Disposition"),
    "extracted.zip"
  );
  const readingDirection: ReadingDirection =
    res.headers.get("X-EPUB-Reading-Direction") === "ltr" ? "ltr" : "rtl";
  const fallbackTitle = params.file.name.toLowerCase().endsWith(".epub")
    ? params.file.name.slice(0, -5)
    : params.file.name;
  const encodedTitle = res.headers.get("X-EPUB-Title");
  let title = fallbackTitle || "Untitled";
  if (encodedTitle) {
    try {
      title = decodeURIComponent(encodedTitle);
    } catch {
      // Keep the file name as a safe fallback for malformed response headers.
    }
  }
  const rawSpreadStartIndex = Math.trunc(
    Number(res.headers.get("X-EPUB-Spread-Start") ?? "0")
  );
  const extractedImageMimeTypes = parseExtractImageMimeTypes(
    res.headers.get("X-EPUB-Image-MIME-Types")
  );
  const arrayBuffer = await zipBlob.arrayBuffer();
  const uint8Array = new Uint8Array(arrayBuffer);

  let unzippedFiles: Record<string, Uint8Array>;
  try {
    unzippedFiles = await unzipAsync(uint8Array);
  } catch {
    throw new ApiError("unzip_failed", "Failed to unpack the ZIP file.");
  }

  if (res.headers.get("X-EPUB-Extract-Metadata") === "zip-v1") {
    return parseExtractManifest(unzippedFiles, title, zipFilename);
  }

  const images: ExtractedImage[] = [];
  for (const [path, content] of Object.entries(unzippedFiles)) {
    const mimeType = getExtractedImageMimeType(path, extractedImageMimeTypes);
    if (mimeType !== undefined) {
      const blob = new Blob([new Uint8Array(content)], {
        type: mimeType,
      });
      const filename = path.split("/").pop() || path;
      images.push({
        blob,
        mimeType,
        name: filename,
        url: URL.createObjectURL(blob),
      });
    }
  }

  if (images.length === 0) {
    throw new ApiError("no_images_found", "No image files were found.");
  }

  return {
    images,
    readingDirection,
    spreadStartIndex:
      Number.isSafeInteger(rawSpreadStartIndex) && rawSpreadStartIndex >= 0
        ? Math.min(rawSpreadStartIndex, images.length)
        : 0,
    title,
    zipBlob,
    zipFilename,
  };
};

const parseExtractManifest = (
  files: Record<string, Uint8Array>,
  fallbackTitle: string,
  zipFilename: string
): ExtractResult => {
  const images: ExtractedImage[] = [];
  try {
    const entry = files[extractManifestPath];
    if (!entry || entry.byteLength > 16 * 1024 * 1024) {
      throw new ApiError("unzip_failed", "");
    }
    const manifest = extractManifestSchema.parse(
      JSON.parse(new TextDecoder().decode(entry))
    );
    for (const [
      index,
      { path, mimeType, ...page },
    ] of manifest.images.entries()) {
      const content = files[`images/${index}`];
      if (!content) {
        throw new ApiError("unzip_failed", "");
      }
      const blob = new File(
        [new Uint8Array(content)],
        path.split("/").pop() || path,
        {
          type: mimeType,
        }
      );
      images.push({
        blob,
        mimeType,
        name: blob.name,
        page,
        url: URL.createObjectURL(blob),
      });
    }
    if (images.length === 0) {
      throw new ApiError("no_images_found", "");
    }
    return {
      chapters: manifest.chapters,
      images,
      metadata: manifest.metadata,
      readingDirection: manifest.readingDirection,
      spreadStartIndex: Math.min(manifest.spreadStartIndex, images.length),
      title: manifest.metadata.title ?? fallbackTitle,
      zipFilename,
    };
  } catch (error) {
    for (const image of images) {
      URL.revokeObjectURL(image.url);
    }
    throw error instanceof ApiError ? error : new ApiError("unzip_failed", "");
  }
};
