export interface Dimensions {
  width: number;
  height: number;
}

export type BuildViewport =
  | { mode: "original"; normalizeRaster?: never }
  | { mode: "auto"; normalizeRaster?: boolean }
  | { mode: "manual"; dimensions: Dimensions; normalizeRaster?: boolean };

export const maxViewportDimension = 2_147_483_647;

export const parseViewportDimensions = (
  width: string,
  height: string
): Dimensions | null => {
  const dimensions = [width.trim(), height.trim()];
  if (!dimensions.every((value) => /^\d+$/u.test(value))) {
    return null;
  }
  const parsedWidth = Number(dimensions[0]);
  const parsedHeight = Number(dimensions[1]);
  if (
    parsedWidth <= 0 ||
    parsedHeight <= 0 ||
    parsedWidth > maxViewportDimension ||
    parsedHeight > maxViewportDimension
  ) {
    return null;
  }
  return { height: parsedHeight, width: parsedWidth };
};

export interface BuildPagePreview extends Dimensions {
  /** First x coordinate in the submitted source image. */
  offset: number;
}

export const getBuildPagePreviews = (
  dimensions: Dimensions,
  cover: boolean,
  readingDirection: string
): BuildPagePreview[] => {
  const { width, height } = dimensions;
  if (cover || width <= height) {
    return [{ height, offset: 0, width }];
  }
  const leftWidth = Math.floor(width / 2);
  const left = { height, offset: 0, width: leftWidth };
  const right = { height, offset: leftWidth, width: width - leftWidth };
  return readingDirection === "ltr" ? [left, right] : [right, left];
};

export const getAutomaticViewport = (
  images: BuildPagePreview[][],
  cover: boolean
): Dimensions | null => {
  const body = images.slice(cover ? 1 : 0).flat();
  const key = ({ width, height }: Dimensions) => `${width}:${height}`;
  const counts = new Map<string, number>();
  for (const page of body) {
    const size = key(page);
    counts.set(size, (counts.get(size) ?? 0) + 1);
  }

  let best = 0;
  let viewport: Dimensions | null = images[0]?.[0] ?? null;
  for (const page of body) {
    const count = counts.get(key(page)) ?? 0;
    if (count > best) {
      best = count;
      viewport = page;
    }
  }
  return viewport;
};
