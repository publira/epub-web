import type { BuildAsset, BuildSplitPolicy } from "#lib/build";
import type { ImageQualityValues } from "#lib/build-quality";

import type { ViewportValues } from "./build-viewport-controls";

const defaultAuthorFields = [{ id: "author-1", value: "" }];
const originalQuality: ImageQualityValues = {
  preset: "original",
  format: "auto",
  longEdge: null,
  jpegQuality: null,
};
const emptyViewport: ViewportValues = {
  height: "",
  mode: "auto",
  normalizeRaster: false,
  width: "",
};

// The language is left empty until the supported languages arrive, and then
// follows the interface language until the user picks one.
export const getEmptyBuildValues = () => ({
  authors: defaultAuthorFields,
  buildAssets: [] as BuildAsset[],
  cover: true,
  direction: "rtl",
  language: "",
  imageQuality: originalQuality,
  spread: "right",
  splitPolicy: "auto" as BuildSplitPolicy,
  title: "",
  viewport: emptyViewport,
});
