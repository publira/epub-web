import { ApiError } from "./mutations";
import { zipAsync } from "./zip";

// The names match those of internal/cbz, which writes the archives that the
// server generates.
const extensions: Record<string, string> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const minDigits = 3;

/** Stores images as the pages of a comic book archive, in their order. */
export const createCBZ = async (
  images: readonly { blob: Blob; mimeType: string }[]
): Promise<Blob> => {
  const digits = Math.max(minDigits, String(images.length).length);
  const pages = await Promise.all(
    images.map(async ({ blob, mimeType }, index) => {
      const extension = extensions[mimeType.toLowerCase()];
      if (!extension) {
        throw new ApiError("invalid_image", "");
      }
      const number = String(index + 1).padStart(digits, "0");
      return [`${number}.${extension}`, await blob.bytes()] as const;
    })
  );
  const archive = await zipAsync(Object.fromEntries(pages), {
    level: 0,
    // The earliest time a ZIP can hold, so the same pages make the same file.
    mtime: new Date(1980, 0, 1),
  });
  return new Blob([new Uint8Array(archive)], {
    type: "application/vnd.comicbook+zip",
  });
};
