import type { UploadSource } from "#lib/uploads";

import type { ViewportValues } from "./build-viewport-controls";

const defaultAuthorFields = [{ id: "author-1", value: "" }];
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
  buildFiles: [] as UploadSource[],
  cover: true,
  direction: "rtl",
  language: "",
  spread: "right",
  title: "",
  viewport: emptyViewport,
});
