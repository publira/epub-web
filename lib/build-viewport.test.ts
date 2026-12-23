import { describe, expect, it } from "vitest";

import {
  getBuildPagePreviews,
  getBuildPageRanges,
  getBuildViewerSlots,
} from "./build-viewport";

describe("Build page numbers", () => {
  const settings = {
    cover: true,
    coverIndex: 1,
    direction: "rtl",
    splitPolicy: "auto",
    spread: "right",
  } as const;
  const portrait = { dimensions: { height: 80, width: 60 }, options: {} };
  const landscape = { dimensions: { height: 60, width: 120 }, options: {} };

  it("counts split halves, blanks and the intact cover in spine order", () => {
    const pages = getBuildPagePreviews(
      [
        landscape,
        landscape,
        { blank: true, dimensions: null, options: {} },
        { ...landscape, options: { split: "keep" } },
        { ...portrait, options: { rotation: 90 } },
        portrait,
      ],
      settings
    );

    expect(getBuildPageRanges(pages)).toStrictEqual([
      { first: 1, last: 2 },
      { first: 3, last: 3 },
      { first: 4, last: 4 },
      { first: 5, last: 5 },
      { first: 6, last: 7 },
      { first: 8, last: 8 },
    ]);
  });

  it("leaves the numbers open from the first image without dimensions", () => {
    const pages = getBuildPagePreviews(
      [portrait, { dimensions: null, options: {} }, portrait],
      settings
    );

    expect(getBuildPageRanges(pages)).toStrictEqual([
      { first: 1, last: 1 },
      null,
      null,
    ]);
  });
});

describe("Build viewer spreads", () => {
  it.each([
    ["ltr", "left", "right"],
    ["rtl", "right", "left"],
  ] as const)(
    "keeps each %s page on its assigned side",
    (direction, first, second) => {
      const pages = [
        { placement: "center" },
        { placement: second },
        { placement: first },
        { placement: first },
        { placement: second },
        { placement: first },
        { placement: "center" },
      ] as const;
      const slots = getBuildViewerSlots([...pages], direction);

      expect(
        slots.map(({ page, number }) => [page?.placement ?? "blank", number])
      ).toStrictEqual([
        ["center", 1],
        ["blank", 2],
        [second, 2],
        [first, 3],
        ["blank", 3],
        [first, 4],
        [second, 5],
        [first, 6],
        ["center", 7],
      ]);
    }
  );
});
