import { describe, expect, it } from "vitest";

import { createBuildAsset, createBuildBlank } from "./build";
import { getEmptyBuildValues, isSameBuild } from "./build-draft";
import type { BuildValues } from "./build-draft";

const getValues = () => {
  const image = createBuildAsset(new File(["1"], "1.png"));
  const blank = createBuildBlank();
  const values = { ...getEmptyBuildValues(), buildAssets: [image, blank] };
  return { blank, image, values };
};

describe(isSameBuild, () => {
  it("matches a draft whose edits were undone", () => {
    const { values } = getValues();
    const undone = {
      ...values,
      buildAssets: values.buildAssets.map((entry) => ({
        ...entry,
        options: { ...entry.options },
      })),
      viewport: { ...values.viewport },
    };

    expect(isSameBuild(values, undone)).toBeTruthy();
  });

  it("tells apart settings, page order, page options, and replaced files", () => {
    const { blank, image, values } = getValues();
    const edits: BuildValues[] = [
      { ...values, title: "Changed" },
      { ...values, viewport: { ...values.viewport, normalizeRaster: true } },
      { ...values, buildAssets: [blank, image] },
      { ...values, buildAssets: [image] },
      {
        ...values,
        buildAssets: [{ ...image, options: { rotation: 90 } }, blank],
      },
      {
        ...values,
        buildAssets: [{ ...image, file: new File(["2"], "1.png") }, blank],
      },
    ];

    expect(edits.map((edit) => isSameBuild(values, edit))).toStrictEqual(
      edits.map(() => false)
    );
  });
});
