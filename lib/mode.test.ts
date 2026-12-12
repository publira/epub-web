import { describe, expect, it } from "vitest";

import { getModeHref, modeOfSegment } from "./mode";

describe(modeOfSegment, () => {
  it("reads the extract page from its segment and the build page otherwise", () => {
    expect([modeOfSegment("extract"), modeOfSegment(null)]).toStrictEqual([
      "extract",
      "build",
    ]);
  });
});

describe(getModeHref, () => {
  it("names the extract mode and leaves the default out, keeping the other parameters", () => {
    const query = new URLSearchParams("lang=ja&mode=extract");

    expect([
      getModeHref(query, "build"),
      getModeHref(new URLSearchParams("lang=ja"), "extract"),
      getModeHref(null, "extract"),
    ]).toStrictEqual(["?lang=ja", "?lang=ja&mode=extract", "?mode=extract"]);
  });
});
