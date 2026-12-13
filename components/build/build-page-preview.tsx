import type { BuildPagePreview, Dimensions } from "#lib/build-viewport";

export interface BuildImagePreviewLayout {
  source: Dimensions;
  rasterSource: Dimensions;
  pages: BuildPagePreview[];
  viewport: Dimensions | null;
  normalizeRaster: boolean;
  resized: boolean;
}

const getPageFrame = (
  layout: BuildImagePreviewLayout,
  page: BuildPagePreview
) => {
  const viewport = layout.viewport ?? page;
  const split = layout.pages.length === 2;
  const rasterized =
    layout.normalizeRaster &&
    (page.width !== viewport.width || page.height !== viewport.height);
  const source = rasterized ? layout.rasterSource : layout.source;
  const image = split ? page : source;
  const scale = Math.min(
    viewport.width / image.width,
    viewport.height / image.height
  );
  let width = image.width * scale;
  let height = image.height * scale;
  if (rasterized) {
    width = Math.round(width);
    height = Math.round(height);
    width = Math.max(1, width);
    height = Math.max(1, height);
  }
  const insetX = (viewport.width - width) / 2;
  const insetY = (viewport.height - height) / 2;
  return {
    image,
    insetX: rasterized ? Math.floor(insetX) : insetX,
    insetY: rasterized ? Math.floor(insetY) : insetY,
    height,
    oriented: layout.resized || (!split && !rasterized),
    rasterized,
    source,
    viewport,
    width,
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
      className={`relative shrink-0 overflow-hidden ${thumbnailWidth ? "ring-1 ring-border" : ""} ${frame.rasterized ? "bg-white" : "bg-card"}`}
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
