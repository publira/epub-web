import { useEffect, useState } from "react";

import { readStoredImage } from "#lib/input-encryption";

import type { ImagePreview } from "./image-preview-cards";

/**
 * The URL that shows a source at full size. An encrypted source has none until
 * it is decrypted into an object URL, which is released on unmount.
 */
export const useSourceURL = (
  source: Pick<ImagePreview, "file" | "url"> | undefined
): string | undefined => {
  const file = source?.file;
  const encrypted =
    file && "project" in file && file.encrypted ? file : undefined;
  const [decrypted, setDecrypted] = useState<string>();

  useEffect(() => {
    if (!encrypted) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    const load = async () => {
      try {
        const image = await readStoredImage(encrypted, signal);
        if (!signal.aborted) {
          url = URL.createObjectURL(image);
          setDecrypted(url);
        }
      } catch {
        // The page keeps its frame without an image, as with a broken URL.
      }
    };
    void load();
    return () => {
      controller.abort();
      setDecrypted(undefined);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [encrypted]);

  return encrypted ? decrypted : source?.url;
};
