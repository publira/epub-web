import type { ComponentProps } from "react";

import type { BuildImageOptions } from "#lib/build";
import type { BuildImageQuality } from "#lib/build-quality";
import { getRotatedDimensions } from "#lib/build-viewport";
import type { BuildPagePreview, Dimensions } from "#lib/build-viewport";
import { getResizedImageDimensions } from "#lib/image";
import type { PreviewImageDimensions } from "#lib/image";

import type { ImagePreview } from "./image-preview-cards";
import type { BuildThumbnailURLs } from "./use-build-thumbnails";
import { useSourceURL } from "./use-source-url";

export interface BuildImagePreviewLayout {
  source?: PreviewImageDimensions;
  options: BuildImageOptions;
  sourceJPEG: boolean;
  pages: BuildPagePreview[];
  viewport: Dimensions | null;
  normalizeRaster: boolean;
  quality: BuildImageQuality | null;
}

export const getPageRasterSize = (
  { normalizeRaster, options, quality, viewport }: BuildImagePreviewLayout,
  page: BuildPagePreview
): Dimensions =>
  getResizedImageDimensions(
    ((normalizeRaster || options.background) && viewport) || page,
    quality && quality.preset !== "original" ? quality.longEdge : 0
  );

const getPageSource = (
  layout: BuildImagePreviewLayout,
  page: BuildPagePreview,
  resized: boolean
) => {
  const { rotation, background } = layout.options;
  const quality = layout.quality?.preset === "original" ? null : layout.quality;
  const jpeg =
    quality?.format === "jpeg" ||
    (quality?.format === "auto" && layout.sourceJPEG);
  const split = layout.pages.length === 2;
  const oriented = !(
    split ||
    resized ||
    jpeg ||
    quality?.format === "png" ||
    rotation ||
    background
  );
  const raw =
    (oriented ? layout.source?.oriented : layout.source?.original) ?? page;
  const source = getRotatedDimensions(raw, rotation);
  return { image: split ? page : source, jpeg, oriented, raw, source };
};

const getPageFrame = (
  layout: BuildImagePreviewLayout,
  page: BuildPagePreview
) => {
  const output = getPageRasterSize(layout, page);
  const resized = output.width !== page.width || output.height !== page.height;
  const { background } = layout.options;
  const normalized = Boolean(
    layout.viewport && (layout.normalizeRaster || background) && resized
  );
  const { image, jpeg, oriented, raw, source } = getPageSource(
    layout,
    page,
    resized
  );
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
    raw,
    source,
    viewport,
    background:
      background ??
      (page.blank ||
      jpeg ||
      (normalized && layout.quality?.preset === "original")
        ? "#ffffff"
        : undefined),
    width: width * scale,
  };
};

export const BuildPageImage = ({
  layout,
  name,
  page,
  thumbnail,
  thumbnailWidth,
  caption,
  url,
}: {
  layout: BuildImagePreviewLayout;
  name: string;
  page: BuildPagePreview;
  thumbnail?: BuildThumbnailURLs;
  thumbnailWidth?: number;
  caption?: string;
  url?: string;
}) => {
  const frame = getPageFrame(layout, page);
  const { image, insetX, insetY, raw, source, viewport } = frame;
  const { rotation } = layout.options;
  const src = thumbnail
    ? thumbnail[frame.oriented ? "oriented" : "original"]
    : url;
  const scale = thumbnailWidth
    ? Math.min(thumbnailWidth / viewport.width, 112 / viewport.height)
    : null;

  const canvas = (
    <div
      aria-label={page.blank ? name : undefined}
      role={page.blank ? "img" : undefined}
      className={`relative shrink-0 overflow-hidden ${thumbnailWidth ? "ring-1 ring-border" : ""} bg-card`}
      style={{
        backgroundColor: frame.background,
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
        {src && (
          <div
            className="absolute top-0"
            style={{
              height: `${(source.height / image.height) * 100}%`,
              left: `${(-page.offset / image.width) * 100}%`,
              width: `${(source.width / image.width) * 100}%`,
            }}
          >
            <img
              src={src}
              alt={name}
              draggable={false}
              className="pointer-events-none absolute top-1/2 left-1/2 max-w-none"
              style={{
                height: `${(raw.height / source.height) * 100}%`,
                imageOrientation: frame.oriented ? "from-image" : "none",
                transform: `translate(-50%, -50%) rotate(${rotation ?? 0}deg)`,
                width: `${(raw.width / source.width) * 100}%`,
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
  return caption ? (
    <figure className="m-0 flex h-full min-w-0 flex-1 flex-col">
      <div className="[container-type:size] flex min-h-0 min-w-0 flex-1 items-center justify-center group-data-[page-side=left]/preview:justify-end group-data-[page-side=right]/preview:justify-start">
        {canvas}
      </div>
      <figcaption
        className="max-h-[30%] shrink-0 overflow-hidden px-2 py-1 text-center text-xs wrap-anywhere text-slate-300"
        title={caption}
      >
        {caption}
      </figcaption>
    </figure>
  ) : (
    canvas
  );
};

/** A page at full size, decrypting a stored source for as long as it is shown. */
export const BuildViewerPageImage = ({
  source,
  ...props
}: Omit<
  ComponentProps<typeof BuildPageImage>,
  "thumbnail" | "thumbnailWidth" | "url"
> & {
  source?: Pick<ImagePreview, "file" | "url">;
}) => <BuildPageImage {...props} url={useSourceURL(source)} />;

export const BuildImageThumbnail = ({
  layout,
  name,
  thumbnail,
}: {
  layout?: BuildImagePreviewLayout;
  name: string;
  thumbnail?: BuildThumbnailURLs;
}) => {
  if (!layout) {
    return (
      thumbnail?.oriented && (
        <img
          src={thumbnail.oriented}
          alt={name}
          draggable={false}
          className="h-full w-full object-contain"
        />
      )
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
          thumbnail={thumbnail}
        />
      ))}
    </div>
  );
};
