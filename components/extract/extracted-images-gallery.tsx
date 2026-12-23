import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { getModeHref } from "#lib/mode";
import { imageArchiveFormats } from "#lib/mutations";
import type { ImageArchiveFormat } from "#lib/mutations";
import type { ExtractedPage } from "#lib/publication";

import { ComicViewerDialog } from "../comic-viewer/comic-viewer-dialog";
import { Button, buttonVariants } from "../ui/button";
import { SelectInput } from "../ui/select-input";

interface ExtractedPreviewItem {
  key: string;
  mimeType: string;
  name: string;
  page?: ExtractedPage;
  sizeLabel: string;
  url: string;
}

interface ExtractedImagesGalleryProps {
  /** The last failure, such as of a download. */
  error?: string;
  /** Whether the result has just arrived. */
  isNew: boolean;
  items: ExtractedPreviewItem[];
  onSeen: () => void;
  onSelectionChange: (keys: string[]) => void;
  sourceName?: string;
  selected: string[];
  onToggle: (key: string) => void;
  onDownloadAllImages?: () => void;
  onDownloadImage: React.MouseEventHandler<HTMLButtonElement>;
  onDownloadSelected: () => void;
  onTransfer: () => void;
  downloading: boolean;
  /** What both archive downloads make. */
  downloadFormat: ImageArchiveFormat;
  onDownloadFormat: (format: ImageArchiveFormat) => void;
  hasMetadata: boolean;
  transferDisabled: boolean;
  transferred: number;
  readingDirection: "ltr" | "rtl";
  spreadStartIndex: number;
  viewerTitle: string;
}

const GalleryImage = ({ image }: { image: ExtractedPreviewItem }) => {
  const t = useClientMessages("gallery");
  const [dimensions, setDimensions] = useState("...");
  return (
    <>
      <div className="mb-2 flex aspect-square items-center justify-center overflow-hidden rounded-control bg-muted">
        <img
          src={image.url}
          alt={image.name}
          loading="lazy"
          onLoad={({ currentTarget }) =>
            setDimensions(
              `${currentTarget.naturalWidth}x${currentTarget.naturalHeight}`
            )
          }
          onError={() => setDimensions("-")}
          className="h-full w-full object-cover"
        />
      </div>
      <p
        className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground"
        title={image.name}
      >
        {image.name}
      </p>
      <p className="m-0 mt-1 text-[11px] text-muted-foreground/90">
        {image.sizeLabel} / {dimensions}
        {image.page?.cover && <> · {t("cover")}</>}
      </p>
    </>
  );
};

export const ExtractedImagesGallery = ({
  error,
  isNew,
  items,
  selected,
  onToggle,
  onDownloadAllImages,
  onDownloadImage,
  onDownloadSelected,
  onSeen,
  onSelectionChange,
  onTransfer,
  downloading,
  downloadFormat,
  onDownloadFormat,
  hasMetadata,
  sourceName,
  transferDisabled,
  transferred,
  readingDirection,
  spreadStartIndex,
  viewerTitle,
}: ExtractedImagesGalleryProps) => {
  const t = useClientMessages();
  const query = useSearchParams();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const buildLink = useRef<HTMLAnchorElement>(null);
  const isTransferring = useRef(false);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const viewerPages = items.map((image) => ({
    id: image.key,
    mimeType: image.mimeType,
    src: image.url,
    title: image.name,
  }));
  const allSelected = selected.length === items.length;

  const showNewResult = useEffectEvent(() => {
    onSeen();
    // The submit button that had the focus is gone. Leave the focus alone when
    // the user has moved it out of the form.
    const { activeElement } = document;
    if (
      !activeElement ||
      activeElement === document.body ||
      activeElement.closest("form")
    ) {
      heading.current?.focus();
    }
  });

  useEffect(() => {
    if (isNew) {
      showNewResult();
    }
  }, [isNew]);

  useEffect(() => {
    // A finished transfer disables the button that started it.
    if (transferred > 0 && isTransferring.current) {
      buildLink.current?.focus();
    }
    isTransferring.current = false;
  }, [transferred]);

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 border-t border-border pt-4"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2
            className="m-0 scroll-mt-4 rounded-control text-base font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            id={headingId}
            ref={heading}
            tabIndex={-1}
          >
            {t("gallery.heading", { count: items.length })}
          </h2>
          {sourceName && (
            <p className="m-0 text-sm wrap-anywhere text-muted-foreground">
              {t("extract.source", { name: sourceName })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            {t("gallery.format.label")}
            <SelectInput
              className="h-8 w-auto py-1"
              disabled={downloading}
              onValueChange={(value) => {
                const format = imageArchiveFormats.find(
                  (name) => name === value
                );
                if (format) {
                  onDownloadFormat(format);
                }
              }}
              value={downloadFormat}
            >
              {imageArchiveFormats.map((format) => (
                <option key={format} value={format}>
                  {t(`gallery.format.${format}`)}
                </option>
              ))}
            </SelectInput>
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={downloading || !onDownloadAllImages}
            onClick={onDownloadAllImages}
          >
            {t("gallery.downloadAll")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={items.length === 0}
            onClick={(event) => {
              // Make this the focus target restored by the native dialog.
              event.currentTarget.focus();
              setIsViewerOpen(true);
            }}
          >
            {t("common.openInComicViewer")}
          </Button>
        </div>
      </div>
      <div className="sticky top-0 z-10 mb-3 grid gap-2 border-b border-border bg-card py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
            <p className="m-0 me-1 text-sm font-medium" aria-live="polite">
              {t("gallery.selectedCount", {
                selected: selected.length,
                total: items.length,
              })}
            </p>
            {/* These stay focusable, since using one leaves it nothing to do. */}
            <Button
              className="px-2 aria-disabled:opacity-50"
              size="sm"
              variant="ghost"
              aria-disabled={allSelected}
              onClick={() => {
                if (!allSelected) {
                  onSelectionChange(items.map(({ key }) => key));
                }
              }}
            >
              {t("gallery.selectAll")}
            </Button>
            <Button
              className="px-2 aria-disabled:opacity-50"
              size="sm"
              variant="ghost"
              aria-disabled={selected.length === 0}
              onClick={() => {
                if (selected.length > 0) {
                  onSelectionChange([]);
                }
              }}
            >
              {t("gallery.clearSelection")}
            </Button>
          </div>
          <div className="flex gap-2 max-sm:w-full">
            <Button
              className="h-auto min-h-8 py-1 whitespace-normal max-sm:flex-1"
              size="sm"
              variant="outline"
              onClick={onDownloadSelected}
              disabled={selected.length === 0 || downloading}
            >
              {t("gallery.downloadSelected")}
            </Button>
            <Button
              className="h-auto min-h-8 py-1 whitespace-normal max-sm:flex-1"
              size="sm"
              onClick={() => {
                isTransferring.current = true;
                onTransfer();
              }}
              disabled={selected.length === 0 || transferDisabled}
            >
              {t("gallery.transfer")}
            </Button>
          </div>
        </div>
        <p
          aria-live="polite"
          aria-atomic="true"
          className="m-0 text-sm font-medium text-destructive empty:sr-only"
        >
          {error}
        </p>
        <div className="flex items-center gap-2">
          <output className="text-sm font-medium text-success empty:sr-only">
            {transferred > 0 &&
              t(
                hasMetadata
                  ? "gallery.transferredWithMetadata"
                  : "gallery.transferred",
                { count: transferred }
              )}
          </output>
          {transferred > 0 && (
            <Link
              className={buttonVariants({
                className: "shrink-0",
                size: "sm",
                variant: "outline",
              })}
              href={getModeHref(query, "build")}
              ref={buildLink}
              replace
            >
              {t("gallery.openBuild")}
            </Link>
          )}
        </div>
      </div>
      <ul
        aria-labelledby={headingId}
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-x-3 gap-y-5 p-0"
      >
        {items.map((image) => (
          <li key={image.key} className="flex min-w-0 flex-col">
            <GalleryImage image={image} />
            {/* The scroll margins keep focused controls clear of the bar. */}
            <label className="mt-auto flex items-center gap-2 pt-2 text-xs">
              <input
                className="scroll-mt-48"
                type="checkbox"
                checked={selected.includes(image.key)}
                aria-label={t("gallery.selectImage", { name: image.name })}
                onChange={() => onToggle(image.key)}
              />
              {t("gallery.select")}
            </label>
            <Button
              aria-label={t("gallery.downloadImage", { name: image.name })}
              className="mt-2 w-full scroll-mt-48"
              data-image-key={image.key}
              size="sm"
              variant="outline"
              onClick={onDownloadImage}
            >
              {t("gallery.download")}
            </Button>
          </li>
        ))}
      </ul>
      {isViewerOpen && (
        <ComicViewerDialog
          onClose={() => setIsViewerOpen(false)}
          pages={viewerPages}
          readingDirection={readingDirection}
          spreadStartIndex={spreadStartIndex}
          title={viewerTitle}
        />
      )}
    </section>
  );
};
