import { useEffect, useRef, useState } from "react";

import { isBuildAsset } from "#lib/build";
import type { BuildEntry } from "#lib/build";

import type { ImagePreview } from "./image-preview-cards";

export const useBuildImagePreviews = (assets: BuildEntry[]): ImagePreview[] => {
  const objectUrlCacheRef = useRef<Map<File, string>>(new Map());
  const [imagePreviews, setImagePreviews] = useState<ImagePreview[]>([]);

  useEffect(() => {
    const cache = objectUrlCacheRef.current;
    const activeFiles = new Set<File>();

    const previews = assets
      .filter(isBuildAsset)
      .map(({ file, id, options }, index) => {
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
          id,
          index,
          lastModified: file.lastModified,
          name: file.name,
          options,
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
  }, [assets]);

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
