import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  getAppConfig,
  getDirectUploads,
  getMaxAssetBytes,
  getMaxImageLongEdge,
  getMaxImagePixels,
  getMaxPages,
  getMaxUploadMB,
  getPublicURL,
  getRequestTimeoutMs,
  getShutdownTimeoutMs,
  getSupportedLanguages,
  parseGoDuration,
} from "./config";

interface ConfigCase {
  env: string | null;
  want: boolean | number | string[];
}

// The cases `internal/config/config_test.go` runs against the Go getters.
const cases = JSON.parse(
  readFileSync(
    new URL("../internal/config/testdata/cases.json", import.meta.url),
    "utf-8"
  )
) as Record<string, ConfigCase[]>;

const getters: Record<
  string,
  (env: Record<string, string | undefined>) => boolean | number | string[]
> = {
  EPUB_WEB_MAX_ASSET_BYTES: getMaxAssetBytes,
  EPUB_WEB_MAX_IMAGE_LONG_EDGE: getMaxImageLongEdge,
  EPUB_WEB_MAX_IMAGE_PIXELS: getMaxImagePixels,
  EPUB_WEB_MAX_PAGES: getMaxPages,
  EPUB_WEB_MAX_UPLOAD_SIZE: getMaxUploadMB,
  EPUB_WEB_REQUEST_TIMEOUT: getRequestTimeoutMs,
  EPUB_WEB_SUPPORTED_LANGUAGES: getSupportedLanguages,
  EPUB_WEB_UPLOAD_SESSION_SECRET: (env) =>
    getDirectUploads({ ...env, EPUB_WEB_S3_BUCKET: "test-bucket" }),
};

describe("the cases shared with internal/config", () => {
  it("covers every getter the cases name", () => {
    expect(Object.keys(cases).toSorted()).toStrictEqual(
      Object.keys(getters).toSorted()
    );
  });

  const rows = Object.entries(cases).flatMap(([name, entries]) =>
    entries.map(({ env, want }) => ({
      env,
      get: getters[name],
      label: env === null ? "unset" : JSON.stringify(env),
      name,
      want,
    }))
  );

  it.each(rows)("$name: reads $label", ({ env, get, name, want }) => {
    expect(get?.(env === null ? {} : { [name]: env })).toStrictEqual(want);
  });
});

describe(getDirectUploads, () => {
  it.each(cases.EPUB_WEB_UPLOAD_SESSION_SECRET)(
    "uses the same session secret rules with a GCS bucket ($env)",
    ({ env, want }) => {
      expect(
        getDirectUploads({
          EPUB_WEB_GCS_BUCKET: "test-bucket",
          EPUB_WEB_UPLOAD_SESSION_SECRET: env ?? undefined,
        })
      ).toBe(want);
    }
  );
});

describe(parseGoDuration, () => {
  it.each(["", "+", "-", ".", ".s", "1", "1.5", "s1", "1s ", "1h-1m"])(
    "rejects %j like time.ParseDuration",
    (value) => {
      expect(parseGoDuration(value)).toBeNull();
    }
  );

  it("keeps the sign", () => {
    expect(parseGoDuration("-1.5s")).toBe(-1_500_000_000n);
  });
});

describe(getShutdownTimeoutMs, () => {
  it("defaults to ten seconds", () => {
    expect(getShutdownTimeoutMs({})).toBe(10_000);
    expect(getShutdownTimeoutMs({ EPUB_WEB_SHUTDOWN_TIMEOUT: "invalid" })).toBe(
      10_000
    );
    expect(getShutdownTimeoutMs({ EPUB_WEB_SHUTDOWN_TIMEOUT: "-1s" })).toBe(
      10_000
    );
  });

  it("reads a Go duration, where 0 means no limit", () => {
    expect(getShutdownTimeoutMs({ EPUB_WEB_SHUTDOWN_TIMEOUT: "30s" })).toBe(
      30_000
    );
    expect(getShutdownTimeoutMs({ EPUB_WEB_SHUTDOWN_TIMEOUT: "0" })).toBe(0);
  });
});

describe(getPublicURL, () => {
  it.each([
    [undefined, ""],
    ["", ""],
    ["https://epub.example.com", "https://epub.example.com"],
    ["https://epub.example.com/", "https://epub.example.com"],
    ["  https://epub.example.com/app/  ", "https://epub.example.com/app"],
    ["http://localhost:8080", "http://localhost:8080"],
    ["ftp://epub.example.com", ""],
    ["https:epub.example.com", ""],
    ["epub.example.com", ""],
    ["https://user@epub.example.com", ""],
    ["https://epub.example.com/?a=1", ""],
    ["https://epub.example.com/#top", ""],
    ["not a url", ""],
  ])("reads %j as %j", (value, want) => {
    expect(getPublicURL({ EPUB_WEB_PUBLIC_URL: value })).toBe(want);
  });
});

describe(getAppConfig, () => {
  it("reads every limit from the given environment", () => {
    expect(
      getAppConfig({
        EPUB_WEB_MAX_ASSET_BYTES: "5242880",
        EPUB_WEB_MAX_IMAGE_LONG_EDGE: "1280",
        EPUB_WEB_MAX_IMAGE_PIXELS: "12000000",
        EPUB_WEB_MAX_PAGES: "250",
        EPUB_WEB_MAX_UPLOAD_SIZE: "32",
        EPUB_WEB_REQUEST_TIMEOUT: "45s",
        EPUB_WEB_SUPPORTED_LANGUAGES: "en,ja",
      })
    ).toStrictEqual({
      directUploads: false,
      maxAssetBytes: 5_242_880,
      maxImageLongEdge: 1280,
      maxImagePixels: 12_000_000,
      maxPages: 250,
      maxUploadMB: 32,
      requestTimeoutMs: 45_000,
      supportedLanguages: ["en", "ja"],
    });
  });
});
