import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { getSafeImageConcurrency, mapConcurrent } from "#lib/async";
import { buildThumbnailSize, getBuildThumbnail } from "#lib/build-thumbnail";
import type { PreviewImageDimensions } from "#lib/image";
import type { UploadSource } from "#lib/uploads";

export interface BuildThumbnailURLs {
  original?: string;
  oriented?: string;
}

interface ThumbnailPreview {
  dimensions: PreviewImageDimensions;
  urls: BuildThumbnailURLs;
}

interface CachedThumbnail {
  controller: AbortController;
  maxDimension: number;
  failed?: boolean;
  preview?: ThumbnailPreview;
}

const releaseThumbnail = ({ controller, preview }: CachedThumbnail) => {
  controller.abort();
  const { original, oriented } = preview?.urls ?? {};
  if (oriented) {
    URL.revokeObjectURL(oriented);
  }
  if (original && original !== oriented) {
    URL.revokeObjectURL(original);
  }
};

const getDevicePixelRatio = () => window.devicePixelRatio || 1;
const getServerPixelRatio = () => 1;

const subscribeToPixelRatio = (onChange: () => void) => {
  if (!window.matchMedia) {
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }

  let query = window.matchMedia(`(resolution: ${getDevicePixelRatio()}dppx)`);
  const update = () => {
    query.removeEventListener("change", update);
    query = window.matchMedia(`(resolution: ${getDevicePixelRatio()}dppx)`);
    query.addEventListener("change", update);
    onChange();
  };
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
};

export const useBuildThumbnails = (
  imagePreviews: readonly { file: UploadSource; url: string }[]
) => {
  const pixelRatio = useSyncExternalStore(
    subscribeToPixelRatio,
    getDevicePixelRatio,
    getServerPixelRatio
  );
  const maxDimension = Math.ceil(buildThumbnailSize * pixelRatio);
  const cacheRef = useRef(new Map<UploadSource, CachedThumbnail>());
  const pendingRef = useRef<Promise<unknown>>(Promise.resolve());
  const [thumbnails, setThumbnails] = useState(
    new Map<UploadSource, ThumbnailPreview | null>()
  );

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      for (const thumbnail of cache.values()) {
        releaseThumbnail(thumbnail);
      }
      cache.clear();
    };
  }, []);

  useEffect(() => {
    const cache = cacheRef.current;
    const active = new Set(imagePreviews.map(({ file }) => file));
    const removed = new Set<UploadSource>();
    for (const [file, thumbnail] of cache) {
      if (!active.has(file) || thumbnail.maxDimension !== maxDimension) {
        cache.delete(file);
        releaseThumbnail(thumbnail);
        removed.add(file);
      }
    }
    if (removed.size > 0) {
      setThumbnails(
        (previous) =>
          new Map([...previous].filter(([file]) => !removed.has(file)))
      );
    }

    const queued = imagePreviews.flatMap(({ file, url }) => {
      const cached = cache.get(file);
      if (cached && !cached.failed) {
        return [];
      }
      const entry: CachedThumbnail = {
        controller: new AbortController(),
        maxDimension,
      };
      cache.set(file, entry);
      return [{ entry, file, url }];
    });
    if (queued.length === 0) {
      return;
    }

    // Keep the same decoding limit even when adding or replacing files while
    // a batch is still in progress.
    pendingRef.current = pendingRef.current.then(() =>
      mapConcurrent(
        queued,
        getSafeImageConcurrency(),
        async ({ entry, file, url }) => {
          const { signal } = entry.controller;
          if (signal.aborted) {
            return;
          }
          try {
            const { dimensions, oriented, original } = await getBuildThumbnail(
              file,
              url,
              maxDimension,
              signal
            );
            if (signal.aborted) {
              return;
            }
            const orientedURL = oriented
              ? URL.createObjectURL(oriented)
              : undefined;
            let originalURL = orientedURL;
            if (original !== oriented) {
              originalURL = original
                ? URL.createObjectURL(original)
                : undefined;
            }
            entry.preview = {
              dimensions,
              urls: { oriented: orientedURL, original: originalURL },
            };
          } catch {
            // An expired or temporarily unavailable stored source can be
            // retried when the selection changes.
            entry.failed = true;
          }
          if (!signal.aborted) {
            const preview = entry.preview ?? null;
            setThumbnails((previous) => new Map(previous).set(file, preview));
          }
        }
      )
    );
  }, [imagePreviews, maxDimension]);

  return thumbnails;
};
