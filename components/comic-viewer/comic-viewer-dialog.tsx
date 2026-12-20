import * as ComicViewer from "@publira/comic-viewer";
import type { ViewerPage } from "@publira/comic-viewer";
import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import { Dialog } from "../ui/dialog";
import { ReaderPageNavigation } from "./reader-page-navigation";

interface ComicViewerPreview {
  count: number;
  numberAt: (index: number) => number;
  renderPage: (index: number) => ReactNode;
}

interface ComicViewerDialogProps {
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
  const t = useClientMessages("comicViewer");

  return (
    <ComicViewer.Viewport
      aria-label={t("pages")}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white"
      {...(preview && {
        // Blank half-sheets are only meaningful in double-page mode.
        doublePageThreshold: 0,
        renderPage: (_page: ViewerPage, index: number) => {
          const content = preview.renderPage(index);
          return (
            content && (
              <ComicViewer.ViewportPage
                className={`${readerPageClass} group/preview`}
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

const ReaderDialog = ({
  onClose,
  preview,
  title,
}: Pick<ComicViewerDialogProps, "onClose" | "preview" | "title">) => {
  const t = useClientMessages("comicViewer");
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const { goToNext, goToPrev, readingDirection } =
    ComicViewer.useViewerContext();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  return (
    <Dialog
      aria-labelledby={titleId}
      className="h-[min(92dvh,900px)] max-h-none w-[min(96vw,1280px)] max-w-none overflow-hidden border-white/15 bg-slate-950 text-slate-50 backdrop:bg-slate-950/70"
      dialogRef={dialogRef}
      onClose={onClose}
      onKeyDown={(event) => {
        // The viewport handles arrows itself. Also accept them from the controls.
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
          return;
        }
        event.preventDefault();
        const forwardKey =
          readingDirection === "rtl" ? "ArrowLeft" : "ArrowRight";
        if (event.key === forwardKey) {
          goToNext();
        } else {
          goToPrev();
        }
      }}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/15 bg-slate-900 px-4 py-2">
          <h2
            id={titleId}
            className="m-0 min-w-0 truncate text-base font-medium"
          >
            {title}
          </h2>
          <button
            aria-label={t("close")}
            className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-control border border-slate-400 bg-slate-950 text-white transition-colors duration-state ease-state hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            onClick={() => dialogRef.current?.close()}
            type="button"
          >
            <X aria-hidden="true" size={22} />
          </button>
        </header>

        <ReaderViewport preview={preview} />
        <ReaderPageNavigation preview={preview} />
      </div>
    </Dialog>
  );
};

export const ComicViewerDialog = ({
  onClose,
  pages,
  preview,
  readingDirection,
  spreadStartIndex,
  title,
}: ComicViewerDialogProps) => (
  <ComicViewer.ViewerProvider
    initialReadingDirection={readingDirection}
    initialViewMode="double"
    pages={pages}
    spreadStartIndex={spreadStartIndex}
  >
    <ReaderDialog onClose={onClose} preview={preview} title={title} />
  </ComicViewer.ViewerProvider>
);
