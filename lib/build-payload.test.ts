import { describe, expect, it } from "vitest";

import { getEmptyBuildValues } from "./build-draft";
import { getBuildPayload } from "./build-payload";

const first = new File(["first"], "first.png", { type: "image/png" });
const second = new File(["second"], "second.png", { type: "image/png" });

const options = {
  chapters: [],
  locale: "ja",
  quality: { preset: "original" },
  supportedLanguages: ["en", "ja"],
  viewport: { dimensions: { height: 800, width: 600 }, mode: "manual" },
} satisfies Parameters<typeof getBuildPayload>[1];

describe(getBuildPayload, () => {
  it("trims text, falls back to the interface language, and omits default overrides", () => {
    const values = {
      ...getEmptyBuildValues(),
      authors: [
        { id: "author-1", value: "  Alice  " },
        { id: "author-2", value: " " },
      ],
      buildAssets: [
        {
          file: first,
          id: "first",
          options: { placement: "auto", split: "auto" },
        },
      ],
      title: "  Book  ",
    } satisfies Parameters<typeof getBuildPayload>[0];

    expect(getBuildPayload(values, options)).toStrictEqual({
      authors: ["Alice"],
      cover: true,
      direction: "rtl",
      files: [first],
      language: "ja",
      layout: "pre-paginated",
      quality: options.quality,
      spread: "right",
      title: "Book",
      viewport: options.viewport,
    });
  });

  it("sends only what a CBZ can hold and ignores hidden EPUB settings", () => {
    const values = {
      ...getEmptyBuildValues(),
      authors: [{ id: "author-1", value: "Alice" }],
      buildAssets: [
        { file: first, id: "first", options: {} },
        { id: "blank", options: { background: "#000000" } },
        { file: second, id: "second", options: { rotation: 90 } },
      ],
      coverAssetId: "second",
      language: "xx",
      layout: "reflowable",
      metadata: { identifier: "", reuseIdentifier: true },
      outputFormat: "cbz",
      profile: "kindle",
      splitPolicy: "keep",
      title: "Comic",
    } satisfies Parameters<typeof getBuildPayload>[0];

    expect(
      getBuildPayload(values, {
        ...options,
        chapters: [{ depth: 0, imageIndex: 1, title: "Chapter" }],
      })
    ).toStrictEqual({
      authors: [],
      blankPages: [{ background: "#000000", before_image: 1 }],
      cover: true,
      cover_index: 1,
      direction: "rtl",
      files: [first, second],
      imageOptions: [{}, { rotation: 90 }],
      language: "ja",
      layout: "pre-paginated",
      outputFormat: "cbz",
      quality: options.quality,
      splitPolicy: "keep",
      spread: "right",
      title: "Comic",
      viewport: options.viewport,
    });
  });

  it("aligns the image indexes and overrides with the submitted files", () => {
    const chapters = [{ depth: 0, imageIndex: 1, title: "Chapter" }];
    const values = {
      ...getEmptyBuildValues(),
      authors: [
        { fileAs: " Smith, Alice ", id: "author-1", value: " Alice Smith " },
      ],
      buildAssets: [
        { id: "blank", options: { background: "#ffffff" } },
        { file: first, id: "first", options: {} },
        { file: second, id: "second", options: { rotation: 90 } },
      ],
      coverAssetId: "second",
      language: "en",
      metadata: { identifier: " urn:uuid:book ", reuseIdentifier: true },
      profile: "kindle",
      splitPolicy: "keep",
    } satisfies Parameters<typeof getBuildPayload>[0];

    expect(getBuildPayload(values, { ...options, chapters })).toMatchObject({
      authors: ["Alice Smith"],
      blankPages: [{ background: "#ffffff", before_image: 0 }],
      chapters,
      cover: true,
      cover_index: 1,
      files: [first, second],
      imageOptions: [{}, { rotation: 90 }],
      language: "en",
      metadata: {
        creators: [{ fileAs: "Smith, Alice", name: "Alice Smith" }],
        identifier: "urn:uuid:book",
      },
      profile: "kindle",
      splitPolicy: "keep",
    });
  });

  it("omits the reflowable viewport and disables a missing cover", () => {
    const payload = getBuildPayload(
      {
        ...getEmptyBuildValues(),
        buildAssets: [{ file: first, id: "first", options: {} }],
        coverAssetId: "removed",
        layout: "reflowable",
      },
      { ...options, supportedLanguages: ["en"] }
    );

    expect(payload.cover).toBeFalsy();
    expect(payload.language).toBe("en");
    expect(payload).not.toHaveProperty("cover_index");
    expect(payload).not.toHaveProperty("viewport");
  });
});
