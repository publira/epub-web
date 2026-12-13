import type { Dimensions } from "./build-viewport";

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

export const getPreviewImageDimensions = async (
  url: string
): Promise<PreviewImageDimensions> => {
  const image = new Image();
  image.src = url;
  await image.decode();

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

export const compressImageFile = async (
  file: File,
  maxDimension = 1920,
  quality = 0.85
): Promise<File> => {
  if (!file.type.startsWith("image/")) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  const original = { height: bitmap.height, width: bitmap.width };
  const { width, height } = getResizedImageDimensions(original, maxDimension);
  if (width === original.width && height === original.height) {
    bitmap.close();
    return file;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return file;
  }

  const outType = file.type === "image/png" ? "image/png" : "image/jpeg";

  if (outType === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }

  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  // oxlint-disable-next-line promise/avoid-new
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(
      resolve,
      outType,
      outType === "image/jpeg" ? quality : undefined
    );
  });

  if (!blob) {
    return file;
  }

  // Match the file extension to the new MIME type.
  const ext = outType === "image/png" ? ".png" : ".jpg";
  const newName = file.name.replace(/\.[^/.]+$/u, "") + ext;

  return new File([blob], newName, {
    lastModified: Date.now(),
    type: outType,
  });
};
