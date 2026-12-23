import type { Dimensions } from "./build-viewport";

/** The image formats the server decodes, by filename extension. */
export const imageMimeTypes: Record<string, string> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export const getResizedImageDimensions = (
  { width, height }: Dimensions,
  maxDimension: number
): Dimensions => {
  if (maxDimension <= 0 || Math.max(width, height) <= maxDimension) {
    return { height, width };
  }
  if (width > height) {
    return {
      height: Math.max(1, Math.round((height * maxDimension) / width)),
      width: maxDimension,
    };
  }
  return {
    height: maxDimension,
    width: Math.max(1, Math.round((width * maxDimension) / height)),
  };
};

export interface PreviewImageDimensions {
  original: Dimensions;
  oriented: Dimensions;
}

export const getPreviewImageDimensions = (
  image: HTMLImageElement
): PreviewImageDimensions => {
  const oriented = { height: image.naturalHeight, width: image.naturalWidth };
  // Natural dimensions account for EXIF rotation. Measure the same image with
  // CSS orientation disabled to match the server's raster dimensions.
  Object.assign(image.style, {
    height: "auto",
    imageOrientation: "none",
    maxHeight: "none",
    maxWidth: "none",
    position: "fixed",
    visibility: "hidden",
    width: "auto",
  });
  document.body.append(image);
  const original = { height: image.offsetHeight, width: image.offsetWidth };
  image.remove();
  return { original, oriented };
};
