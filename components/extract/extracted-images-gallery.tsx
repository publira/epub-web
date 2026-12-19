import { useEffect, useRef, useState } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import type { ExtractedPage } from "#lib/publication";

import { ComicViewerDialog } from "../comic-viewer/comic-viewer-dialog";
import { Button } from "../ui/button";
import { ScrollRow } from "../ui/scroll-row";

interface ExtractedPreviewItem {
  key: string;
  mimeType: string;
  name: string;
  page?: ExtractedPage;
  sizeLabel: string;
  url: string;
}

interface ExtractedImagesGalleryProps {
  items: ExtractedPreviewItem[];
  selected: string[];
  onToggle: (key: string) => void;
  onDownloadAllImages?: () => void;
  onDownloadImage: React.MouseEventHandler<HTMLButtonElement>;
  onDownloadSelected: () => void;
  onTransfer: () => void;
  downloading: boolean;
  hasMetadata: boolean;
  transferDisabled: boolean;
  transferred: number;
  readingDirection: "ltr" | "rtl";
  spreadStartIndex: number;
  viewerTitle: string;
}

const GalleryImage = ({ image }: { image: ExtractedPreviewItem }) => {
  const t = useClientMessages();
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
      <p className="truncate text-xs text-muted-foreground" title={image.name}>
        {image.name}
      </p>
      <p className="m-0 mt-1 text-[11px] text-muted-foreground/90">
        {image.sizeLabel} / {dimensions}
        {image.page?.cover && <> · {t("gallery.cover")}</>}
      </p>
    </>
  );
};

export const ExtractedImagesGallery = ({
  items,
  selected,
  onToggle,
  onDownloadAllImages,
  onDownloadImage,
  onDownloadSelected,
  onTransfer,
  downloading,
  hasMetadata,
  transferDisabled,
  transferred,
  readingDirection,
  spreadStartIndex,
  viewerTitle,
}: ExtractedImagesGalleryProps) => {
  const t = useClientMessages();
  const viewerDialogRef = useRef<HTMLDialogElement>(null);
  const [isViewerOpen, setIsViewerOpen] = useState(false);
  const viewerPages = items.map((image) => ({
    id: image.key,
    mimeType: image.mimeType,
    src: image.url,
    title: image.name,
  }));

  useEffect(() => {
    const dialog = viewerDialogRef.current;
    if (isViewerOpen && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [isViewerOpen]);

  return (
    <div className="mt-6 min-w-0 border-t border-border pt-6">
      <h3 className="mb-3 text-sm font-medium">
        {t("gallery.heading", { count: items.length })}
      </h3>
      <div className="mb-3 flex flex-row-reverse flex-wrap items-center justify-between gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={items.length === 0}
          onClick={() => setIsViewerOpen(true)}
        >
          {t("common.openInComicViewer")}
        </Button>
        <div className="flex flex-wrap items-center gap-2">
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
            variant="outline"
            onClick={onDownloadSelected}
            disabled={selected.length === 0 || downloading}
          >
            {t("gallery.downloadSelected")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onTransfer}
            disabled={selected.length === 0 || transferDisabled}
          >
            {t("gallery.transfer")}
          </Button>
        </div>
      </div>
      {transferred > 0 && (
        <output>
          {t(
            hasMetadata
              ? "gallery.transferredWithMetadata"
              : "gallery.transferred",
            { count: transferred }
          )}
        </output>
      )}
      <ScrollRow>
        {items.map((image) => (
          <div key={image.key} className="group w-32 shrink-0 snap-start">
            <GalleryImage image={image} />
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={selected.includes(image.key)}
                aria-label={t("gallery.selectImage", { name: image.name })}
                onChange={() => onToggle(image.key)}
              />
              {t("gallery.select")}
            </label>
            <Button
              className="mt-2 w-full"
              data-image-key={image.key}
              size="sm"
              variant="outline"
              onClick={onDownloadImage}
            >
              {t("gallery.download")}
            </Button>
          </div>
        ))}
      </ScrollRow>
      {isViewerOpen && (
        <ComicViewerDialog
          dialogRef={viewerDialogRef}
          onClose={() => setIsViewerOpen(false)}
          pages={viewerPages}
          readingDirection={readingDirection}
          spreadStartIndex={spreadStartIndex}
          title={viewerTitle}
        />
      )}
    </div>
  );
};
