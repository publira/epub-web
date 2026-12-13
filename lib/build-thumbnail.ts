import { getPreviewImageDimensions, getResizedImageDimensions } from "./image";
import type { PreviewImageDimensions } from "./image";
import { getImageOrientation } from "./image-orientation";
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

const readSource = async (source: UploadSource, signal: AbortSignal) => {
  if (!("project" in source)) {
    return source;
  }
  const response = await fetch(source.url, { signal });
  if (!response.ok) {
    throw new Error("Could not load the stored image");
  }
  return response.blob();
};

export const getBuildThumbnail = async (
  source: UploadSource,
  url: string,
  maxDimension: number,
  signal: AbortSignal
): Promise<BuildThumbnail> => {
  const blob = await readSource(source, signal);
  signal.throwIfAborted();
  const stored = "project" in source;
  const image = new Image();
  const sourceURL = stored ? URL.createObjectURL(blob) : url;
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
    if (stored) {
      URL.revokeObjectURL(sourceURL);
    }
    signal.removeEventListener("abort", releaseImage);
    releaseImage();
  }
};
