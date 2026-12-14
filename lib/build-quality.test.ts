import { describe, expect, it } from "vitest";

import {
  defaultCustomImageQuality,
  getBuildImageQuality,
  maxBuildQualityLongEdge,
  maxBuildRasterPixels,
} from "./build-quality";
import type { ImageQualityValues } from "./build-quality";

const unlimited = { maxImageLongEdge: 0, maxImagePixels: 0 };
const constrained = { maxImageLongEdge: 1600, maxImagePixels: 1200 };
const custom = {
  format: "jpeg",
  jpegQuality: null,
  longEdge: null,
  preset: "custom",
} satisfies ImageQualityValues;

describe("build image quality", () => {
  it("caps the edge using the configured limits and the raster ceiling", () => {
    expect(maxBuildQualityLongEdge(unlimited)).toBe(maxBuildRasterPixels);
    expect(
      maxBuildQualityLongEdge({ ...unlimited, maxImageLongEdge: 1600 })
    ).toBe(1600);
    expect(maxBuildQualityLongEdge(constrained)).toBe(1200);
    expect(defaultCustomImageQuality(constrained)).toStrictEqual({
      jpegQuality: 82,
      longEdge: 1200,
    });
  });

  it("keeps original images and clamps resized presets", () => {
    expect(
      getBuildImageQuality({ ...custom, preset: "original" }, constrained)
    ).toStrictEqual({
      preset: "original",
    });
    expect(
      getBuildImageQuality({ ...custom, preset: "high" }, constrained)
    ).toStrictEqual({
      format: "jpeg",
      jpegQuality: 92,
      longEdge: 1200,
      preset: "high",
    });
    expect(getBuildImageQuality(custom, constrained)).toStrictEqual({
      format: "jpeg",
      jpegQuality: 82,
      longEdge: 1200,
      preset: "custom",
    });
  });

  it.each([
    { jpegQuality: "0" },
    { jpegQuality: "101" },
    { jpegQuality: "8e1" },
    { longEdge: "0" },
    { longEdge: "1201" },
    { longEdge: "12.5" },
  ])("rejects out-of-range or fractional custom values %j", (input) => {
    expect(
      getBuildImageQuality({ ...custom, ...input }, constrained)
    ).toBeNull();
  });

  it("accepts boundary integers and ignores JPEG quality for PNG output", () => {
    expect(
      getBuildImageQuality(
        { ...custom, jpegQuality: "100", longEdge: " 1200 " },
        constrained
      )
    ).toMatchObject({
      jpegQuality: 100,
      longEdge: 1200,
    });
    expect(
      getBuildImageQuality(
        { ...custom, format: "png", jpegQuality: "invalid", longEdge: "1" },
        constrained
      )
    ).toMatchObject({
      format: "png",
      jpegQuality: 82,
      longEdge: 1,
    });
  });
});
