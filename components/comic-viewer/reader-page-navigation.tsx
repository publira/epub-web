import * as ComicViewer from "@publira/comic-viewer";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { useClientMessages } from "#components/i18n/client-messages";

const navigationButtonClass =
  "grid size-11 place-items-center rounded-control border border-slate-400 bg-slate-950 text-white transition-colors duration-state ease-state enabled:cursor-pointer enabled:hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:border-slate-600 disabled:text-slate-400";

export const ReaderPageNavigation = ({
  preview,
}: {
  preview?: { count: number; numberAt: (index: number) => number };
}) => {
  const t = useClientMessages();
  const { currentIndex, pages, readingDirection } =
    ComicViewer.useViewerContext();
  const next = pages[currentIndex + 1];
  const lastIndex =
    next && next.layout !== "spread" && pages[currentIndex]?.layout !== "spread"
      ? currentIndex + 1
      : currentIndex;

  return (
    <nav
      aria-label={t("comicViewer.navigation")}
      className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-t border-white/15 bg-slate-900 px-3 py-2"
      dir={readingDirection}
    >
      <ComicViewer.PreviousPageButton
        aria-label={t("comicViewer.previousPage")}
        className={navigationButtonClass}
      >
        <ChevronLeft aria-hidden="true" className="rtl:rotate-180" size={24} />
      </ComicViewer.PreviousPageButton>
      <ComicViewer.PageProgress
        aria-label={t("comicViewer.progress")}
        className="mx-auto grid w-full max-w-xs min-w-0 gap-1"
      >
        <ComicViewer.PageProgressTrack
          max={preview?.count}
          value={preview?.numberAt(lastIndex)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-slate-600 accent-sky-300 [&::-moz-progress-bar]:bg-sky-300 [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-sky-300"
        />
        <ComicViewer.PageStatus
          className="text-center text-sm wrap-anywhere text-slate-100 tabular-nums"
          format={({ firstPage, lastPage, pageCount }) => {
            const first = preview?.numberAt(firstPage - 1) ?? firstPage;
            const last = preview?.numberAt(lastPage - 1) ?? lastPage;
            return t(
              first === last
                ? "comicViewer.pageSingle"
                : "comicViewer.pageRange",
              { count: preview?.count ?? pageCount, first, last }
            );
          }}
        />
      </ComicViewer.PageProgress>
      <ComicViewer.NextPageButton
        aria-label={t("comicViewer.nextPage")}
        className={navigationButtonClass}
      >
        <ChevronRight aria-hidden="true" className="rtl:rotate-180" size={24} />
      </ComicViewer.NextPageButton>
    </nav>
  );
};
