import type { Locale } from "#locales";

const mebibyte = 1024 * 1024;

const fixed1 = { maximumFractionDigits: 1, minimumFractionDigits: 1 };
const fixed2 = { maximumFractionDigits: 2, minimumFractionDigits: 2 };

export const formatMiBFromBytes = (locale: Locale, bytes: number): string =>
  `${new Intl.NumberFormat(locale, fixed1).format(bytes / mebibyte)} MiB`;

export const formatSizeLabel = (locale: Locale, bytes: number): string =>
  bytes >= mebibyte
    ? `${new Intl.NumberFormat(locale, fixed2).format(bytes / mebibyte)} MiB`
    : `${new Intl.NumberFormat(locale, fixed1).format(bytes / 1024)} KiB`;

export const formatSecondsFromMs = (locale: Locale, ms: number): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(ms / 1000);

export const formatLanguageName = (locale: Locale, code: string): string => {
  try {
    return new Intl.DisplayNames(locale, { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** A file's modification time, in the browser's time zone. */
export const formatLastModified = (
  locale: Locale,
  lastModified: number
): string => {
  const date = new Date(lastModified);
  // File metadata can contain a timestamp outside JavaScript's Date range.
  if (Number.isNaN(date.getTime())) {
    return String(lastModified);
  }

  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
};
