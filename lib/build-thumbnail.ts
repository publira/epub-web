import { getPreviewImageDimensions, getResizedImageDimensions } from "./image";
import type { PreviewImageDimensions } from "./image";
import { getImageOrientation } from "./image-orientation";
import { readStoredImage } from "./input-encryption";
import type { UploadSource } from "./uploads";

// The unframed fallback fills the 128px card. Framed pages are at most 112px
// across, including both halves when a spread is split.
export const buildThumbnailSize = 128;

export interface BuildThumbnail {
  dimensions: PreviewImageDimensions;
  oriented: Blob | null;
  original: Blob | null;
}

const encodeThumbnail = (canvas: HTMLCanvasElement): Promise<Blob | null> => {
  const { promise, resolve } = Promise.withResolvers<Blob | null>();
  canvas.toBlob(resolve);
  return promise;
};

const undoImageOrientation = (
  canvas: HTMLCanvasElement,
  orientation: number
): HTMLCanvasElement => {
  const raw = document.createElement("canvas");
  raw.width = orientation >= 5 ? canvas.height : canvas.width;
  raw.height = orientation >= 5 ? canvas.width : canvas.height;
  const context = raw.getContext("2d");
  if (!context) {
    throw new Error("Thumbnail canvas unavailable");
  }

  const { height, width } = raw;
  // Invert the EXIF transform on the small canvas so split and re-encoded
  // pages use the same raster orientation as the EPUB builder.
  switch (orientation) {
    case 2: {
      context.setTransform(-1, 0, 0, 1, width, 0);
      break;
    }
    case 3: {
      context.setTransform(-1, 0, 0, -1, width, height);
      break;
    }
    case 4: {
      context.setTransform(1, 0, 0, -1, 0, height);
      break;
    }
    case 5: {
      context.setTransform(0, 1, 1, 0, 0, 0);
      break;
    }
    case 6: {
      context.setTransform(0, -1, 1, 0, 0, height);
      break;
    }
    case 7: {
      context.setTransform(0, -1, -1, 0, width, height);
      break;
    }
    case 8: {
      context.setTransform(0, 1, -1, 0, width, 0);
      break;
    }
    default: {
      break;
    }
  }
  context.drawImage(canvas, 0, 0);
  return raw;
};

export const getBuildThumbnail = async (
  source: UploadSource,
  maxDimension: number,
  signal: AbortSignal
): Promise<BuildThumbnail> => {
  const blob =
    "project" in source ? await readStoredImage(source, signal) : source;
  signal.throwIfAborted();
  const image = new Image();
  // The URL of a preview is released while its page is hidden, so the decode
  // uses one of its own.
  const sourceURL = URL.createObjectURL(blob);
  const releaseImage = () => image.removeAttribute("src");
  signal.addEventListener("abort", releaseImage, { once: true });
  image.src = sourceURL;
  try {
    await image.decode();
    signal.throwIfAborted();
    const dimensions = getPreviewImageDimensions(image);
    try {
      const { height, width } = getResizedImageDimensions(
        dimensions.oriented,
        maxDimension
      );
      const orientation = getImageOrientation(await blob.arrayBuffer());
      signal.throwIfAborted();

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) {
        return { dimensions, oriented: null, original: null };
      }
      image.style.imageOrientation = "from-image";
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, width, height);
      releaseImage();
      const raw =
        orientation === 1 ? canvas : undoImageOrientation(canvas, orientation);
      const oriented = await encodeThumbnail(canvas);
      const original = raw === canvas ? oriented : await encodeThumbnail(raw);
      return { dimensions, oriented, original };
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof DOMException)) {
        throw error;
      }
      return { dimensions, oriented: null, original: null };
    }
  } finally {
    URL.revokeObjectURL(sourceURL);
    signal.removeEventListener("abort", releaseImage);
    releaseImage();
  }
};
