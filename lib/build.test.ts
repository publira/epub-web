import { vi, describe, expect, it } from "vitest";

import { loadMessages } from "#locales";

import {
  createBuildAsset,
  compareFilesByLastModified,
  compareFilesByName,
  getFileImagePixels,
  validateSelectedBuildFiles,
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

  it("getFileImagePixels() returns width * height and closes bitmap", async () => {
    const close = vi.fn<() => void>();
    const createImageBitmapMock = vi
      .fn<
        (
          file: File
        ) => Promise<{ close: () => void; height: number; width: number }>
      >()
      .mockResolvedValue({
        close,
        height: 40,
        width: 30,
      });
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const pixels = await getFileImagePixels(createMockFile("a.png", 1));
    expect(pixels).toBe(1200);
    expect(close).toHaveBeenCalledOnce();
    expect(createImageBitmapMock).toHaveBeenCalledOnce();

    vi.unstubAllGlobals();
  }, 1000);

  it("validateSelectedBuildFiles() validates max pages", () => {
    const files = [
      createMockFile("1.png", 1),
      createMockFile("2.png", 1),
      createMockFile("3.png", 1),
    ];

    expect(
      validateSelectedBuildFiles(files, {
        maxAssetBytes: 0,
        maxPages: 2,
        maxUploadMB: 0,
      })?.(en)
    ).toBe("An EPUB can have up to 2 pages.");
  }, 1000);

  it("validateSelectedBuildFiles() validates max upload size", () => {
    const files = [createMockFile("1.png", 2 * 1024 * 1024)];

    expect(
      validateSelectedBuildFiles(files, {
        maxAssetBytes: 0,
        maxPages: 0,
        maxUploadMB: 1,
      })?.(en)
    ).toBe("Each request can be up to 1 MiB.");
  }, 1000);

  it("validateSelectedBuildFiles() validates max per-asset size", () => {
    const files = [createMockFile("1.png", 2 * 1024 * 1024)];

    expect(
      validateSelectedBuildFiles(files, {
        maxAssetBytes: 1024 * 1024,
        maxPages: 0,
        maxUploadMB: 0,
      })?.(en)
    ).toBe("Each image can be up to 1.0 MiB.");
  }, 1000);

  it("validateSelectedBuildFiles() returns null when valid", () => {
    const files = [createMockFile("1.png", 10)];

    expect(
      validateSelectedBuildFiles(files, {
        maxAssetBytes: 1024,
        maxPages: 10,
        maxUploadMB: 1,
      })
    ).toBeNull();
  }, 1000);
});
