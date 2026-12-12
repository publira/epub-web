"use client";

import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import { Suspense, useId } from "react";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { getModeHref, modeOfSegment, modes } from "#lib/mode";

import { buttonVariants } from "../ui/button";

interface ModeTabsProps {
  /** Prefixes the IDs of the tabs and their panel. */
  idPrefix: string;
  /** The request's query, or null in the prerendered shell. */
  query: URLSearchParams | null;
}

// Each tab links to the page's public URL with its `?mode=`, which proxy.go
// routes to app/[locale]/(editor).
const ModeTabs = ({ idPrefix, query }: ModeTabsProps) => {
  const intl = useIntl();
  const mode = modeOfSegment(useSelectedLayoutSegment());

  return (
    <div
      className="grid grid-cols-2 gap-2"
      role="tablist"
      aria-label={intl.formatMessage({ id: "app.modeTabs.label" })}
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
          <FormattedMessage id={`app.modeTabs.${option}`} />
        </Link>
      ))}
    </div>
  );
};

const ModeTabsWithQuery = ({ idPrefix }: Pick<ModeTabsProps, "idPrefix">) => (
  <ModeTabs idPrefix={idPrefix} query={useSearchParams()} />
);

/** The tabs of the modes, over the page of the selected one. */
export const ModeTabPanel = ({ children }: { children: ReactNode }) => {
  const segment = useSelectedLayoutSegment();
  // The previous language's page stays in the document while hidden, so the
  // IDs are unique to each instance.
  const idPrefix = useId();

  return (
    <>
      <Suspense fallback={<ModeTabs idPrefix={idPrefix} query={null} />}>
        <ModeTabsWithQuery idPrefix={idPrefix} />
      </Suspense>

      <div
        aria-labelledby={`${idPrefix}-tab-${modeOfSegment(segment)}`}
        className="min-w-0"
        id={`${idPrefix}-panel`}
        role="tabpanel"
        tabIndex={0}
      >
        {children}
      </div>
    </>
  );
};
