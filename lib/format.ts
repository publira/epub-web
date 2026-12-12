import type { AppIntl } from "./i18n";

type Formatter = AppIntl["format"];

const mebibyte = 1024 * 1024;

const fixed1 = { maximumFractionDigits: 1, minimumFractionDigits: 1 };
const fixed2 = { maximumFractionDigits: 2, minimumFractionDigits: 2 };

export const formatMiBFromBytes = (format: Formatter, bytes: number): string =>
  `${format.number(bytes / mebibyte, fixed1)} MiB`;

export const formatSizeLabel = (format: Formatter, bytes: number): string =>
  bytes >= mebibyte
    ? `${format.number(bytes / mebibyte, fixed2)} MiB`
    : `${format.number(bytes / 1024, fixed1)} KiB`;

export const formatSecondsFromMs = (format: Formatter, ms: number): string =>
  format.number(ms / 1000, { maximumFractionDigits: 1 });

export const formatLanguageName = (format: Formatter, code: string): string =>
  format.displayName(code, { type: "language" });

/** A file's modification time, in the browser's time zone. */
export const formatLastModified = (
  format: Formatter,
  lastModified: number
): string =>
  format.dateTime(lastModified, {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    // The provider carries the server's time zone, since the page is rendered
    // there, but the time belongs to a file on the visitor's machine.
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: "numeric",
  });
