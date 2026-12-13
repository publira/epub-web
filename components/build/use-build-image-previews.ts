import { useEffect, useRef, useState } from "react";

import { buildFileKey } from "#lib/build";
import type { UploadSource } from "#lib/uploads";

import type { ImagePreview } from "./image-preview-cards";

export const useBuildImagePreviews = (
  buildFiles: UploadSource[]
): ImagePreview[] => {
  const objectUrlCacheRef = useRef<Map<File, string>>(new Map());
  const [imagePreviews, setImagePreviews] = useState<ImagePreview[]>([]);

  useEffect(() => {
    const cache = objectUrlCacheRef.current;
    const activeFiles = new Set<File>();

    const previews = buildFiles.map((file, index) => {
      const key = buildFileKey(file);
      let url: string;
      if ("project" in file) {
        ({ url } = file);
      } else {
        activeFiles.add(file);
        url = cache.get(file) ?? URL.createObjectURL(file);
        cache.set(file, url);
      }

      return {
        file,
        id: `${key}:${index}`,
        index,
        lastModified: file.lastModified,
        mimeType: file.type,
        name: file.name,
        url,
      };
    });

    for (const [file, url] of cache) {
      if (!activeFiles.has(file)) {
        URL.revokeObjectURL(url);
        cache.delete(file);
      }
    }

    setImagePreviews(previews);
  }, [buildFiles]);

  useEffect(() => {
    const cache = objectUrlCacheRef.current;
    return () => {
      for (const url of cache.values()) {
        URL.revokeObjectURL(url);
      }
      // A page shown again creates them anew.
      cache.clear();
    };
  }, []);

  return imagePreviews;
};
