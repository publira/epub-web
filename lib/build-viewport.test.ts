import { describe, expect, it } from "vitest";

import { getBuildViewerSlots } from "./build-viewport";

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
