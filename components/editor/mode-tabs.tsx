"use client";

import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import { Suspense, createContext, use, useId } from "react";
import type { ReactNode } from "react";

import { useClientMessages } from "#components/i18n/client-messages";
import { getModeHref, modeOfSegment, modes } from "#lib/mode";

import { buttonVariants } from "../ui/button";
import { useDraftChoicePending } from "./draft-recovery";

const ModeTabsIdContext = createContext("");

/**
 * Relates the tabs to their panel. The previous language's page stays in the
 * document while hidden, so the IDs are unique to each instance.
 */
export const ModeTabsProvider = ({ children }: { children: ReactNode }) => {
  const id = useId();
  return <ModeTabsIdContext value={id}>{children}</ModeTabsIdContext>;
};

// Only the selected tab is in the tab order, so the arrow keys reach the rest.
const handleArrowKeys: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  const tabs = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
  ];
  const index = tabs.indexOf(event.target as HTMLElement);
  if (step && index !== -1) {
    event.preventDefault();
    tabs.at((index + step) % tabs.length)?.focus();
  }
};

interface ModeTabListProps {
  /** The request's query, or null in the prerendered shell. */
  query: URLSearchParams | null;
}

// Each tab links to the page's public URL with its `?mode=`, which proxy.go
// routes to app/[locale]/(editor).
const ModeTabList = ({ query }: ModeTabListProps) => {
  const t = useClientMessages("app.modeTabs");
  const idPrefix = use(ModeTabsIdContext);
  const mode = modeOfSegment(useSelectedLayoutSegment());
  const choosingDraft = useDraftChoicePending();

  return (
    <div
      aria-label={t("label")}
      className="grid grid-cols-2 gap-2"
      inert={choosingDraft}
      onKeyDown={handleArrowKeys}
      role="tablist"
      tabIndex={-1}
    >
      {modes.map((option) => (
        <Link
          aria-controls={`${idPrefix}-panel`}
          aria-selected={mode === option}
          className={buttonVariants({
            active: mode === option,
            variant: "tab",
          })}
          href={getModeHref(query, option)}
          id={`${idPrefix}-tab-${option}`}
          key={option}
          replace
          role="tab"
          scroll={false}
          tabIndex={mode === option ? 0 : -1}
        >
          {t(option)}
        </Link>
      ))}
    </div>
  );
};

const ModeTabListWithQuery = () => <ModeTabList query={useSearchParams()} />;

/** The tabs of the modes, for the header. */
export const ModeTabs = () => (
  <Suspense fallback={<ModeTabList query={null} />}>
    <ModeTabListWithQuery />
  </Suspense>
);

/** The page of the selected mode. */
export const ModeTabPanel = ({ children }: { children: ReactNode }) => {
  const idPrefix = use(ModeTabsIdContext);
  const mode = modeOfSegment(useSelectedLayoutSegment());

  return (
    <div
      aria-labelledby={`${idPrefix}-tab-${mode}`}
      className="min-w-0"
      id={`${idPrefix}-panel`}
      role="tabpanel"
      tabIndex={0}
    >
      {children}
    </div>
  );
};
