import { describe, expect, it } from "vitest";

import { loadMessages } from "#locales/test-catalogs";

import {
  createBuildAsset,
  createBuildBlank,
  getBuildBlankPages,
  compareFilesByLastModified,
  compareFilesByName,
  validateBuildEntries,
} from "./build";
import { createAppIntl } from "./i18n";

const en = createAppIntl("en", await loadMessages("en"));

const createMockFile = (name: string, size: number, lastModified = 1): File =>
  ({ lastModified, name, size }) as File;

describe("build helpers", () => {
  it("sorts files by natural name and last modified time", () => {
    const files = [
      createMockFile("page-10.png", 1, 30),
      createMockFile("page-2.png", 1, 10),
      createMockFile("Page-1.png", 1, 20),
    ];

    expect(
      [...files].toSorted(compareFilesByName).map((file) => file.name)
    ).toStrictEqual(["Page-1.png", "page-2.png", "page-10.png"]);
    expect(
      [...files].toSorted(compareFilesByLastModified).map((file) => file.name)
    ).toStrictEqual(["page-2.png", "Page-1.png", "page-10.png"]);
  }, 1000);

  it("assigns a distinct asset ID to each occurrence of the same file", () => {
    const file = createMockFile("page-01.png", 1024, 123_456);
    const first = createBuildAsset(file);
    const second = createBuildAsset(file);

    expect(first.id).not.toBe(second.id);
    expect(first.file).toBe(second.file);
  });

  it("validateBuildEntries() validates max pages", () => {
    const files = [
      createMockFile("1.png", 1),
      createMockFile("2.png", 1),
      createMockFile("3.png", 1),
    ];

    expect(
      validateBuildEntries(files.map(createBuildAsset), {
        maxAssetBytes: 0,
        maxPages: 2,
        maxUploadMB: 0,
      })?.(en)
    ).toBe("An EPUB can have up to 2 pages.");
  }, 1000);

  it("validateBuildEntries() counts blank pages toward max pages", () => {
    const entries = [
      createBuildAsset(createMockFile("1.png", 1)),
      createBuildBlank(),
    ];
    const limits = { maxAssetBytes: 0, maxUploadMB: 0 };

    expect(
      validateBuildEntries(entries, { ...limits, maxPages: 1 })?.(en)
    ).toBe("An EPUB can have up to 1 page.");
    expect(
      validateBuildEntries(entries, { ...limits, maxPages: 2 })
    ).toBeNull();
  });

  it("validateBuildEntries() validates max upload size", () => {
    const files = [createMockFile("1.png", 2 * 1024 * 1024)];

    expect(
      validateBuildEntries(files.map(createBuildAsset), {
        maxAssetBytes: 0,
        maxPages: 0,
        maxUploadMB: 1,
      })?.(en)
    ).toBe("Each request can be up to 1 MiB.");
  }, 1000);

  it("validateBuildEntries() validates max per-asset size", () => {
    const files = [createMockFile("1.png", 2 * 1024 * 1024)];

    expect(
      validateBuildEntries(files.map(createBuildAsset), {
        maxAssetBytes: 1024 * 1024,
        maxPages: 0,
        maxUploadMB: 0,
      })?.(en)
    ).toBe("Each image can be up to 1.0 MiB.");
  }, 1000);

  it("validateBuildEntries() returns null when valid", () => {
    const files = [createMockFile("1.png", 10)];

    expect(
      validateBuildEntries(files.map(createBuildAsset), {
        maxAssetBytes: 1024,
        maxPages: 10,
        maxUploadMB: 1,
      })
    ).toBeNull();
  }, 1000);
});

describe("blank page order", () => {
  it("keeps stable identities while calculating blank positions from the reordered draft", () => {
    const first = createBuildAsset(new File(["one"], "one.png"));
    const second = createBuildAsset(new File(["two"], "two.png"));
    const blank = { ...createBuildBlank(), options: { background: "#2299ee" } };
    const trailing = createBuildBlank();

    expect(getBuildBlankPages([first, blank, second, trailing])).toStrictEqual([
      { before_image: 1, background: "#2299ee" },
      { before_image: 2 },
    ]);
    expect(getBuildBlankPages([blank, trailing, second, first])).toStrictEqual([
      { before_image: 0, background: "#2299ee" },
      { before_image: 0 },
    ]);
    expect(blank.id).not.toBe(trailing.id);
  });
});
