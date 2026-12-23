import { describe, expect, it } from "vitest";

import {
  chapterTitlesFit,
  getChapterEntries,
  getChapterRows,
  importChapterMarkers,
  maxChapterTitleBytes,
  removeChapterMarker,
} from "./build-chapters";

describe("build chapters", () => {
  it("imports selected images and attaches a missing target's children to its parent", () => {
    const markers = importChapterMarkers(
      [
        { depth: 0, title: "Part" },
        { depth: 1, imageIndex: 0, title: "Omitted" },
        { depth: 2, imageIndex: 1, title: "Opening" },
        { depth: 1, imageIndex: 2, title: "Closing" },
      ],
      new Map([
        [1, "first"],
        [2, "second"],
      ]),
      "book"
    );

    expect(markers).toStrictEqual([
      {
        assetId: undefined,
        id: "book-chapter-0",
        parentId: undefined,
        title: "Part",
      },
      {
        assetId: "first",
        id: "book-chapter-2",
        parentId: "book-chapter-0",
        title: "Opening",
      },
      {
        assetId: "second",
        id: "book-chapter-3",
        parentId: "book-chapter-0",
        title: "Closing",
      },
    ]);
  });

  it("reattaches children when a marker is removed", () => {
    const part = { id: "part", title: "Part" };
    const chapter = {
      assetId: "first",
      id: "chapter",
      parentId: "part",
      title: "Chapter",
    };
    const section = {
      assetId: "second",
      id: "section",
      parentId: "chapter",
      title: "Section",
    };

    expect(
      removeChapterMarker([part, chapter, section], chapter)
    ).toStrictEqual([part, { ...section, parentId: "part" }]);
  });

  it("promotes a chapter when reordering places it outside its parent section", () => {
    const rows = getChapterRows(
      [
        { id: "part", title: "Part" },
        { assetId: "first", id: "opening", parentId: "part", title: "Opening" },
        {
          assetId: "last",
          id: "closing",
          parentId: "part",
          title: " Closing ",
        },
        { assetId: "middle", id: "interlude", title: "Interlude" },
      ],
      [{ id: "first" }, { id: "middle" }, { id: "last" }]
    );

    expect(rows.at(-1)?.parentId).toBeUndefined();
    expect(getChapterEntries(rows)).toStrictEqual([
      { depth: 0, imageIndex: undefined, title: "Part" },
      { depth: 1, imageIndex: 0, title: "Opening" },
      { depth: 0, imageIndex: 1, title: "Interlude" },
      { depth: 0, imageIndex: 2, title: "Closing" },
    ]);
  });

  it("counts UTF-8 bytes against both the title and aggregate limits", () => {
    const title = "é".repeat(maxChapterTitleBytes / 2);
    const entries = Array.from({ length: 16 }, () => ({ depth: 0, title }));

    expect(chapterTitlesFit(entries)).toBeTruthy();
    expect(
      chapterTitlesFit([...entries, { depth: 0, title: "a" }])
    ).toBeFalsy();
    expect(chapterTitlesFit([{ depth: 0, title: `${title}a` }])).toBeFalsy();
  });
});
