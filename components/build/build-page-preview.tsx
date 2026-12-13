import type { BuildPagePreview, Dimensions } from "#lib/build-viewport";

export interface BuildImagePreviewLayout {
  source: Dimensions;
  rasterSource: Dimensions;
  pages: BuildPagePreview[];
  viewport: Dimensions | null;
  normalizeRaster: boolean;
  cover: boolean;
  oriented: boolean;
}

interface BuildPageThumbnailProps {
  source: Dimensions;
  page: BuildPagePreview;
  viewport: Dimensions;
  url: string;
  maxWidth: number;
  oriented: boolean;
  split: boolean;
  rasterized: boolean;
}

const BuildPageThumbnail = ({
  source,
  page,
  viewport,
  url,
  maxWidth,
  oriented,
  split,
  rasterized,
}: BuildPageThumbnailProps) => {
  const viewportScale = Math.min(
    maxWidth / viewport.width,
    112 / viewport.height
  );
  const width = viewport.width * viewportScale;
  const height = viewport.height * viewportScale;
  const image = split ? page : source;
  const imageScale = Math.min(width / image.width, height / image.height);

  return (
    <div
      className={`grid shrink-0 place-items-center ring-1 ring-border ${rasterized ? "bg-white" : "bg-card"}`}
      style={{ height, width }}
    >
      <div
        className="relative overflow-hidden"
        style={{
          height: image.height * imageScale,
          width: image.width * imageScale,
        }}
      >
        <img
          src={url}
          alt=""
          draggable={false}
          className="pointer-events-none absolute top-0 max-w-none"
          style={{
            height: source.height * imageScale,
            imageOrientation: oriented ? "from-image" : "none",
            left: -page.offset * imageScale,
            width: source.width * imageScale,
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
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- The composite preview represents a single input image.
    <div role="img" aria-label={name} className="flex items-center gap-1">
      {layout.pages.map((page) => {
        const viewport = layout.viewport ?? page;
        const rasterized =
          layout.normalizeRaster &&
          (page.width !== viewport.width || page.height !== viewport.height);
        return (
          <BuildPageThumbnail
            key={page.offset}
            source={rasterized ? layout.rasterSource : layout.source}
            page={page}
            viewport={viewport}
            url={url}
            maxWidth={layout.pages.length === 1 ? 112 : 56}
            split={layout.pages.length > 1}
            oriented={layout.oriented && !rasterized}
            rasterized={rasterized}
          />
        );
      })}
    </div>
  );
};
