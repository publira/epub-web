import type { BuildImageQuality } from "#lib/build-quality";
import type { BuildPagePreview, Dimensions } from "#lib/build-viewport";
import { getResizedImageDimensions } from "#lib/image";
import type { PreviewImageDimensions } from "#lib/image";

export interface BuildImagePreviewLayout {
  source: PreviewImageDimensions;
  sourceJPEG: boolean;
  pages: BuildPagePreview[];
  viewport: Dimensions | null;
  normalizeRaster: boolean;
  quality: BuildImageQuality | null;
}

export const getPageRasterSize = (
  { normalizeRaster, quality, viewport }: BuildImagePreviewLayout,
  page: BuildPagePreview
): Dimensions =>
  getResizedImageDimensions(
    (normalizeRaster && viewport) || page,
    quality && quality.preset !== "original" ? quality.longEdge : 0
  );

const getPageFrame = (
  layout: BuildImagePreviewLayout,
  page: BuildPagePreview
) => {
  const output = getPageRasterSize(layout, page);
  const split = layout.pages.length === 2;
  const resized = output.width !== page.width || output.height !== page.height;
  const normalized = layout.normalizeRaster && resized;
  const quality = layout.quality?.preset === "original" ? null : layout.quality;
  const jpeg =
    quality?.format === "jpeg" ||
    (quality?.format === "auto" && layout.sourceJPEG);
  const rewritesEncoding = quality && (jpeg || quality.format === "png");
  const oriented = !(split || resized || rewritesEncoding);
  const source = oriented ? layout.source.oriented : layout.source.original;
  const image = split ? page : source;
  const raster = resized ? output : image;
  const viewport = layout.viewport ?? output;
  const scale = Math.min(
    viewport.width / raster.width,
    viewport.height / raster.height
  );
  let { height, width } = raster;
  let insetX = 0;
  let insetY = 0;

  if (normalized) {
    const fit = Math.min(
      raster.width / image.width,
      raster.height / image.height
    );
    width = Math.max(1, Math.round(image.width * fit));
    height = Math.max(1, Math.round(image.height * fit));
    insetX = Math.floor((raster.width - width) / 2);
    insetY = Math.floor((raster.height - height) / 2);
  }

  return {
    height: height * scale,
    image,
    insetX: insetX * scale + (viewport.width - raster.width * scale) / 2,
    insetY: insetY * scale + (viewport.height - raster.height * scale) / 2,
    oriented,
    source,
    viewport,
    white: jpeg || (normalized && !quality),
    width: width * scale,
  };
};

export const BuildPageImage = ({
  layout,
  name,
  page,
  thumbnailWidth,
  url,
}: {
  layout: BuildImagePreviewLayout;
  name: string;
  page: BuildPagePreview;
  thumbnailWidth?: number;
  url: string;
}) => {
  const frame = getPageFrame(layout, page);
  const { image, insetX, insetY, source, viewport } = frame;
  const scale = thumbnailWidth
    ? Math.min(thumbnailWidth / viewport.width, 112 / viewport.height)
    : null;

  return (
    <div
      className={`relative shrink-0 overflow-hidden ${thumbnailWidth ? "ring-1 ring-border" : ""} ${frame.white ? "bg-white" : "bg-card"}`}
      style={{
        aspectRatio: `${viewport.width} / ${viewport.height}`,
        width:
          scale === null
            ? `min(100cqw, calc(100cqh * ${viewport.width / viewport.height}))`
            : viewport.width * scale,
      }}
    >
      <div
        className="absolute overflow-hidden"
        style={{
          height: `${(frame.height / viewport.height) * 100}%`,
          left: `${(insetX / viewport.width) * 100}%`,
          top: `${(insetY / viewport.height) * 100}%`,
          width: `${(frame.width / viewport.width) * 100}%`,
        }}
      >
        <img
          src={url}
          alt={name}
          draggable={false}
          className="pointer-events-none absolute top-0 max-w-none"
          style={{
            height: `${(source.height / image.height) * 100}%`,
            imageOrientation: frame.oriented ? "from-image" : "none",
            left: `${(-page.offset / image.width) * 100}%`,
            width: `${(source.width / image.width) * 100}%`,
          }}
        />
      </div>
    </div>
  );
};

export const BuildImageThumbnail = ({
  layout,
  name,
  url,
}: {
  layout?: BuildImagePreviewLayout;
  name: string;
  url: string;
}) => {
  if (!layout) {
    return (
      <img
        src={url}
        alt={name}
        draggable={false}
        className="h-full w-full object-contain"
      />
    );
  }

  return (
    // A split image uses two independently fitted and clipped thumbnails.
    <div
      className={`flex items-center gap-1 ${layout.pages[0].placement === "right" ? "flex-row-reverse" : ""}`}
    >
      {layout.pages.map((page, index) => (
        <BuildPageImage
          key={page.offset}
          layout={layout}
          name={index === 0 ? name : ""}
          page={page}
          thumbnailWidth={layout.pages.length === 1 ? 112 : 56}
          url={url}
        />
      ))}
    </div>
  );
};
