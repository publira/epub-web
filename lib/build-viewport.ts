import type {
  BuildImageOptions,
  BuildPlacement,
  BuildRotation,
  BuildSplitPolicy,
} from "./build";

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
  blank?: true;
  /** First x coordinate in the rotated source raster. */
  offset: number;
  placement: BuildPlacement;
}

export interface BuildPageSettings {
  cover: boolean;
  coverIndex?: number;
  direction: string;
  spread: string;
  splitPolicy: BuildSplitPolicy;
}

const getAutomaticPlacement = (
  index: number,
  spread: string
): BuildPlacement => {
  if (index === 0 || spread === "center") {
    return "center";
  }
  return (index % 2 === 1) === (spread === "left") ? "left" : "right";
};

export const getRotatedDimensions = (
  dimensions: Dimensions,
  rotation: BuildRotation | undefined
): Dimensions =>
  rotation === 90 || rotation === 270
    ? { width: dimensions.height, height: dimensions.width }
    : dimensions;

export const getBuildPagePreviews = (
  images: {
    blank?: boolean;
    dimensions: Dimensions | null;
    options: BuildImageOptions;
  }[],
  { cover, coverIndex = 0, direction, spread, splitPolicy }: BuildPageSettings
): (BuildPagePreview[] | null)[] => {
  let bodyCount = 0;
  return images.map(({ blank, dimensions, options }, index) => {
    const isCover = cover && index === coverIndex && !blank;
    const placement =
      options.placement && options.placement !== "auto"
        ? options.placement
        : getAutomaticPlacement(bodyCount, spread);
    if (blank) {
      bodyCount += 1;
      // The blank takes its dimensions from the book after image sizes are known.
      return [{ blank: true, width: 0, height: 0, offset: 0, placement }];
    }
    if (!dimensions) {
      bodyCount += isCover ? 0 : 1;
      return null;
    }
    const { height, width } = getRotatedDimensions(
      dimensions,
      options.rotation
    );
    if (isCover) {
      return [{ height, offset: 0, placement: "center", width }];
    }
    const split =
      options.split === "split" ||
      (options.split !== "keep" && splitPolicy === "auto" && width > height);
    if (split) {
      if (width < 2) {
        bodyCount += 1;
        return null;
      }
      const leftWidth = Math.floor(width / 2);
      const left = {
        height,
        offset: 0,
        placement: "left",
        width: leftWidth,
      } as const;
      const right = {
        height,
        offset: leftWidth,
        placement: "right",
        width: width - leftWidth,
      } as const;
      bodyCount += 2;
      return direction === "ltr" ? [left, right] : [right, left];
    }
    bodyCount += 1;
    return [{ height, offset: 0, placement, width }];
  });
};

export const getAutomaticViewport = (
  images: BuildPagePreview[][],
  cover: boolean,
  coverIndex = 0
): Dimensions | null => {
  const body = images
    .filter((_, index) => !cover || index !== coverIndex)
    .flat()
    .filter((page) => !page.blank);
  const key = ({ width, height }: Dimensions) => `${width}:${height}`;
  const counts = new Map<string, number>();
  for (const page of body) {
    const size = key(page);
    counts.set(size, (counts.get(size) ?? 0) + 1);
  }

  let best = 0;
  let viewport: Dimensions | null =
    images.flat().find((page) => !page.blank) ?? null;
  for (const page of body) {
    const count = counts.get(key(page)) ?? 0;
    if (count > best) {
      best = count;
      viewport = page;
    }
  }
  return viewport;
};

/** Keeps explicit sides in the double-page viewer by filling empty half-sheets. */
export const getBuildViewerSlots = <T extends { placement: BuildPlacement }>(
  pages: T[],
  direction: "ltr" | "rtl"
): { page?: T; number: number }[] => {
  const firstSide = direction === "ltr" ? "left" : "right";
  const slots: { page?: T; number: number }[] = [];
  let awaitingSecondSide = false;
  for (const [index, page] of pages.entries()) {
    const number = index + 1;
    if (page.placement === firstSide && awaitingSecondSide) {
      slots.push({ number: number - 1 });
    } else if (
      page.placement !== "center" &&
      page.placement !== firstSide &&
      !awaitingSecondSide
    ) {
      slots.push({ number });
    }
    slots.push({ number, page });
    awaitingSecondSide = page.placement === firstSide;
  }
  return slots;
};
