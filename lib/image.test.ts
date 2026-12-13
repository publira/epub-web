import { describe, expect, it } from "vitest";

import { getResizedImageDimensions } from "./image";

describe(getResizedImageDimensions, () => {
  it("preserves images within the cap and never upscales", () => {
    expect(
      getResizedImageDimensions({ height: 200, width: 100 }, 400)
    ).toStrictEqual({ height: 200, width: 100 });
  });

  it("rounds the proportional short edge and keeps narrow images visible", () => {
    expect(getResizedImageDimensions({ height: 3, width: 8 }, 4)).toStrictEqual(
      { height: 2, width: 4 }
    );
    expect(
      getResizedImageDimensions({ height: 400, width: 1 }, 200)
    ).toStrictEqual({ height: 200, width: 1 });
  });
});
