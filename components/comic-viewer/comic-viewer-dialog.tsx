import * as ComicViewer from "@publira/comic-viewer";
import type { ViewerPage } from "@publira/comic-viewer";
import { X } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import { Dialog } from "../ui/dialog";
import { ReaderPageNavigation, ReaderToolbar } from "./reader-page-navigation";

interface ComicViewerPreview {
  count: number;
  numberAt: (index: number) => number;
  renderPage: (index: number) => ReactNode;
}

interface ComicViewerDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  onClose: () => void;
  pages: readonly ViewerPage[];
  preview?: ComicViewerPreview;
  readingDirection: "ltr" | "rtl";
  spreadStartIndex: number;
  title: string;
}

const readerPageClass =
  "flex h-full min-h-0 min-w-0 flex-1 items-center justify-center data-[page-side=left]:justify-end data-[page-side=right]:justify-start";

const ReaderPage = () => (
  <ComicViewer.ViewportPage className={readerPageClass}>
    <ComicViewer.PageCanvas className="h-full max-h-full w-auto max-w-full bg-slate-900 object-contain" />
  </ComicViewer.ViewportPage>
);

const ReaderViewport = ({ preview }: { preview?: ComicViewerPreview }) => {
  const t = useClientMessages();

  return (
    <ComicViewer.Viewport
      aria-label={t("comicViewer.pages")}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden outline-none"
      {...(preview && {
        // Blank half-sheets are only meaningful in double-page mode.
        doublePageThreshold: 0,
        renderPage: (_page: ViewerPage, index: number) => {
          const content = preview.renderPage(index);
          return (
            content && (
              <ComicViewer.ViewportPage
                className={`${readerPageClass} [container-type:size]`}
              >
                {content}
              </ComicViewer.ViewportPage>
            )
          );
        },
      })}
    >
      <ComicViewer.ViewportTrack className="flex h-full w-[300%] flex-none basis-[300%] transform-[translateX(-33.3333%)_translateX(var(--pcv-drag-offset,0px))] data-dragging:transition-none data-[transition-state=active]:transition-transform data-[transition-state=active]:duration-260 data-[transition-state=active]:ease-out data-[transition-state=active]:data-[slide-direction=left]:transform-[translateX(-66.6667%)_translateX(var(--pcv-drag-offset,0px))] data-[transition-state=active]:data-[slide-direction=right]:transform-[translateX(0)_translateX(var(--pcv-drag-offset,0px))] motion-reduce:transition-none">
        <ComicViewer.ViewportPageSet className="flex h-full min-w-0 flex-none basis-1/3 items-stretch justify-center data-[page-side=left]:justify-start data-[page-side=right]:justify-end">
          <ComicViewer.ViewportPageSlot className="flex min-w-0 flex-1 items-center justify-center data-[view-mode=double]:max-w-1/2 data-[view-mode=double]:flex-none data-[view-mode=double]:basis-1/2 data-[page-layout=spread]:data-[view-mode=double]:max-w-full data-[page-layout=spread]:data-[view-mode=double]:basis-full">
            {preview ? undefined : <ReaderPage />}
          </ComicViewer.ViewportPageSlot>
        </ComicViewer.ViewportPageSet>
      </ComicViewer.ViewportTrack>
    </ComicViewer.Viewport>
  );
};

export const ComicViewerDialog = ({
  dialogRef,
  onClose,
  pages,
  preview,
  readingDirection,
  spreadStartIndex,
  title,
}: ComicViewerDialogProps) => {
  const t = useClientMessages();
  const titleId = useId();

  return (
    <Dialog
      aria-labelledby={titleId}
      className="h-[min(92dvh,900px)] max-h-none w-[min(96vw,1280px)] max-w-none overflow-hidden border-white/15 bg-slate-950 text-slate-50 backdrop:bg-slate-950/70"
      dialogRef={dialogRef}
      onClose={onClose}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/15 bg-slate-900 px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="m-0 truncate text-base font-medium">
              {title}
            </h2>
            <p className="m-0 mt-0.5 text-xs text-slate-300">
              {t("comicViewer.pageCount", {
                count: preview?.count ?? pages.length,
              })}
            </p>
          </div>
          <button
            aria-label={t("comicViewer.close")}
            className="grid size-10 cursor-pointer place-items-center rounded-control text-slate-100 transition-colors duration-state ease-state hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
            onClick={() => dialogRef.current?.close()}
            type="button"
          >
            <X aria-hidden="true" size={22} />
          </button>
        </header>

        <ComicViewer.Root
          className="relative flex min-h-0 flex-1 overflow-hidden bg-slate-950 text-slate-50"
          initialReadingDirection={readingDirection}
          initialViewMode="double"
          pages={pages}
          spreadStartIndex={spreadStartIndex}
        >
          <ReaderViewport preview={preview} />
          <ReaderToolbar preview={preview} />
          <ReaderPageNavigation />
        </ComicViewer.Root>
      </div>
    </Dialog>
  );
};
