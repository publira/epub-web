/**
 * Reads the EPUB_WEB_* environment variables on the server, at request time,
 * with the semantics of `internal/config`: a missing or malformed value falls
 * back to the default, and 0 means unlimited where a knob allows it. Both run
 * the cases in `internal/config/testdata/cases.json`.
 */

type Env = Readonly<Record<string, string | undefined>>;

/** The limits the UI checks a request against before sending it. */
export interface AppConfig {
  directUploads: boolean;
  maxAssetBytes: number;
  maxImageLongEdge: number;
  maxImagePixels: number;
  maxPages: number;
  maxUploadMB: number;
  requestTimeoutMs: number;
  supportedLanguages: string[];
}

export const defaultMaxUploadSizeMB = 64;
export const defaultMaxPages = 100;
export const defaultMaxAssetBytes = 16 * 1024 * 1024;
export const defaultMaxImagePixels = 4_000_000;
export const defaultMaxImageLongEdge = 2048;
export const defaultRequestTimeoutMs = 60_000;
export const defaultShutdownTimeoutMs = 10_000;
export const defaultSupportedLanguages: readonly string[] = ["ja", "en"];

const maxInt64 = 2n ** 63n - 1n;
const minInt64 = -(2n ** 63n);

/** Go's `strconv.ParseInt(value, 10, 64)`, or null where it fails. */
const parseInt64 = (value: string | undefined): bigint | null => {
  if (value === undefined || !/^[+-]?\d+$/u.test(value)) {
    return null;
  }

  const parsed = BigInt(value);
  return parsed > maxInt64 || parsed < minInt64 ? null : parsed;
};

const nonNegative = (value: string | undefined, fallback: number): number => {
  const parsed = parseInt64(value);
  return parsed === null || parsed < 0n ? fallback : Number(parsed);
};

const nanosecondsPerUnit: Record<string, bigint> = {
  h: 3_600_000_000_000n,
  m: 60_000_000_000n,
  ms: 1_000_000n,
  ns: 1n,
  s: 1_000_000_000n,
  us: 1000n,
  µs: 1000n,
  μs: 1000n,
};

/**
 * Go's `time.ParseDuration` in nanoseconds, or null where it fails: a sequence
 * of decimal numbers, each with a unit, such as "1m30s" or "1.5h", or "0".
 */
export const parseGoDuration = (value: string | undefined): bigint | null => {
  if (value === undefined) {
    return null;
  }

  let rest = value;
  let negative = false;
  if (rest.startsWith("-") || rest.startsWith("+")) {
    negative = rest.startsWith("-");
    rest = rest.slice(1);
  }
  if (rest === "0") {
    return 0n;
  }
  if (rest === "") {
    return null;
  }

  const component = /^(?<integer>\d*)(?:\.(?<fraction>\d*))?(?<unit>[^\d.]+)/u;
  let total = 0n;
  while (rest !== "") {
    const match = component.exec(rest);
    if (!match) {
      return null;
    }
    const {
      integer = "",
      fraction = "",
      unit: unitName = "",
    } = match.groups ?? {};
    // A number needs at least one digit; the unit, which runs up to the next
    // digit or dot, has to be known.
    if (integer === "" && fraction === "") {
      return null;
    }
    const unit = nanosecondsPerUnit[unitName];
    if (unit === undefined) {
      return null;
    }

    total += BigInt(integer || "0") * unit;
    if (fraction !== "") {
      total += (BigInt(fraction) * unit) / 10n ** BigInt(fraction.length);
    }
    if (total > maxInt64) {
      return null;
    }
    rest = rest.slice(match[0].length);
  }

  return negative ? -total : total;
};

/** A duration variable in whole milliseconds, truncated like Go's `Duration.Milliseconds`. */
const durationMs = (value: string | undefined, fallback: number): number => {
  const parsed = parseGoDuration(value);
  return parsed === null || parsed < 0n
    ? fallback
    : Number(parsed / 1_000_000n);
};

/** EPUB_WEB_MAX_UPLOAD_SIZE: the largest request body in MiB. */
export const getMaxUploadMB = (env: Env = process.env): number =>
  nonNegative(env.EPUB_WEB_MAX_UPLOAD_SIZE, defaultMaxUploadSizeMB);

/** EPUB_WEB_MAX_PAGES: the most images in a build or an extraction. */
export const getMaxPages = (env: Env = process.env): number =>
  nonNegative(env.EPUB_WEB_MAX_PAGES, defaultMaxPages);

/** EPUB_WEB_MAX_ASSET_BYTES: the largest single image. */
export const getMaxAssetBytes = (env: Env = process.env): number =>
  nonNegative(env.EPUB_WEB_MAX_ASSET_BYTES, defaultMaxAssetBytes);

/** EPUB_WEB_MAX_IMAGE_PIXELS: the largest width × height of an image. */
export const getMaxImagePixels = (env: Env = process.env): number =>
  nonNegative(env.EPUB_WEB_MAX_IMAGE_PIXELS, defaultMaxImagePixels);

/** EPUB_WEB_MAX_IMAGE_LONG_EDGE: the longest edge of an image in pixels. */
export const getMaxImageLongEdge = (env: Env = process.env): number =>
  nonNegative(env.EPUB_WEB_MAX_IMAGE_LONG_EDGE, defaultMaxImageLongEdge);

/** EPUB_WEB_REQUEST_TIMEOUT: how long an API request may take. */
export const getRequestTimeoutMs = (env: Env = process.env): number =>
  durationMs(env.EPUB_WEB_REQUEST_TIMEOUT, defaultRequestTimeoutMs);

/** EPUB_WEB_SHUTDOWN_TIMEOUT: how long a graceful shutdown may take. */
export const getShutdownTimeoutMs = (env: Env = process.env): number =>
  durationMs(env.EPUB_WEB_SHUTDOWN_TIMEOUT, defaultShutdownTimeoutMs);

/** EPUB_WEB_SUPPORTED_LANGUAGES: the EPUB metadata languages, the default first. */
export const getSupportedLanguages = (env: Env = process.env): string[] => {
  const languages = (env.EPUB_WEB_SUPPORTED_LANGUAGES ?? "")
    .split(",")
    .map((language) => language.trim())
    .filter((language) => language !== "");

  return languages.length > 0 ? languages : [...defaultSupportedLanguages];
};

/**
 * EPUB_WEB_PUBLIC_URL: the absolute http(s) URL the app is published at,
 * without a trailing slash, or "" when unset or malformed, which leaves the
 * page's canonical and alternate links root-relative.
 */
export const getPublicURL = (env: Env = process.env): string => {
  const value = (env.EPUB_WEB_PUBLIC_URL ?? "").trim();
  // Only an absolute URL; WHATWG would also take "https:host".
  if (!/^https?:\/\//iu.test(value)) {
    return "";
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "";
  }
  if (
    url.host === "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return "";
  }

  return `${url.protocol}//${url.host}${url.pathname}`.replace(/\/$/u, "");
};

/** Direct uploads require a bucket and a shared 256-bit session secret. */
export const getDirectUploads = (env: Env = process.env): boolean => {
  const secret = env.EPUB_WEB_UPLOAD_SESSION_SECRET ?? "";
  return (
    Boolean(env.EPUB_WEB_GCS_BUCKET || env.EPUB_WEB_S3_BUCKET) &&
    /^[A-Za-z0-9_-]{43,}$/u.test(secret) &&
    secret.length % 4 !== 1
  );
};

/** The limits the UI needs, read from the environment of this request. */
export const getAppConfig = (env: Env = process.env): AppConfig => ({
  directUploads: getDirectUploads(env),
  maxAssetBytes: getMaxAssetBytes(env),
  maxImageLongEdge: getMaxImageLongEdge(env),
  maxImagePixels: getMaxImagePixels(env),
  maxPages: getMaxPages(env),
  maxUploadMB: getMaxUploadMB(env),
  requestTimeoutMs: getRequestTimeoutMs(env),
  supportedLanguages: getSupportedLanguages(env),
});
