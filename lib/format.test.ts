import { expect, describe, it } from "vitest";

import { loadMessages } from "#locales";

import {
  formatLanguageName,
  formatLastModified,
  formatMiBFromBytes,
  formatSecondsFromMs,
  formatSizeLabel,
} from "./format";
import { createAppIntl } from "./i18n";

const en = createAppIntl("en", await loadMessages("en"));
const ja = createAppIntl("ja", await loadMessages("ja"));

describe("format helpers", () => {
  it("formats MiB with one decimal", () => {
    expect(formatMiBFromBytes(en.format, 1_572_864)).toBe("1.5 MiB");
  }, 1000);

  it("formats size label by unit", () => {
    expect(formatSizeLabel(en.format, 1536)).toBe("1.5 KiB");
    expect(formatSizeLabel(en.format, 2 * 1024 * 1024)).toBe("2.00 MiB");
  }, 1000);

  it("formats milliseconds to seconds", () => {
    expect(formatSecondsFromMs(en.format, 2000)).toBe("2");
    expect(formatSecondsFromMs(en.format, 2500)).toBe("2.5");
  }, 1000);

  it("formats language codes as display names in the current locale", () => {
    expect(formatLanguageName(en.format, "ja")).toBe("Japanese");
    expect(formatLanguageName(en.format, "en")).toBe("English");
    expect(formatLanguageName(ja.format, "ja")).toBe("日本語");
    expect(formatLanguageName(ja.format, "en")).toBe("英語");
  }, 1000);

  it("returns code as-is for unknown language", () => {
    expect(formatLanguageName(en.format, "zzz")).toBe("zzz");
  }, 1000);

  it("formats dates in the current locale", () => {
    const timestamp = Date.UTC(2026, 8, 22, 3, 4);

    expect(formatLastModified(en.format, timestamp)).toBe(
      new Intl.DateTimeFormat("en", {
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(timestamp)
    );
    expect(formatLastModified(ja.format, timestamp)).not.toBe(
      formatLastModified(en.format, timestamp)
    );
  }, 1000);
});
