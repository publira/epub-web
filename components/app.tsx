"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegment } from "next/navigation";
import { Suspense, useCallback, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { getModeHref, modeOfSegment, modes } from "#lib/mode";

import { EditorStateProvider } from "./editor/editor-state";
import { LanguageSwitcher } from "./i18n/language-switcher";
import { PrivacyDialog } from "./privacy-dialog";
import { TermsDialog } from "./terms-dialog";
import { Badge } from "./ui/badge";
import { buttonVariants } from "./ui/button";
import { Card } from "./ui/card";

const renderEpubLibraryLink = (chunks: ReactNode[]) => (
  <a
    className="font-medium text-primary underline underline-offset-4"
    href="https://pkg.go.dev/github.com/publira/epub"
    rel="noopener noreferrer"
    target="_blank"
  >
    {chunks}
  </a>
);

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

interface AppProps {
  /** The page of the selected mode. */
  children: ReactNode;
}

export const App = ({ children }: AppProps) => {
  const segment = useSelectedLayoutSegment();
  // The previous language's page stays in the document while hidden, so the
  // IDs are unique to each instance.
  const idPrefix = useId();
  const [queryClient, setQueryClient] = useState(() => new QueryClient());
  void setQueryClient;
  const termsDialogRef = useRef<HTMLDialogElement>(null);
  const privacyDialogRef = useRef<HTMLDialogElement>(null);

  const handleOpenTerms = useCallback(() => {
    const dialog = termsDialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);
  const handleOpenPrivacy = useCallback(() => {
    const dialog = privacyDialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <EditorStateProvider>
        <div className="flex min-h-dvh flex-col">
          <main className="mx-auto my-10 grid w-content flex-1 content-start gap-5 max-md:my-4 max-md:w-content-sm">
            <header>
              <Card className="p-fluid">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge>EPUB Web</Badge>
                  <LanguageSwitcher />
                </div>
                <h1 className="mt-2 mb-3 text-hero font-medium">
                  <FormattedMessage id="app.heading" />
                </h1>
                <p className="m-0 leading-7">
                  <FormattedMessage id="app.description" />
                </p>
              </Card>
            </header>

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

            <TermsDialog dialogRef={termsDialogRef} />
            <PrivacyDialog dialogRef={privacyDialogRef} />
          </main>

          <footer className="pb-4">
            <div className="mx-auto w-content border border-border bg-surface px-4 py-4 text-sm text-muted-foreground max-md:w-content-sm">
              <p className="m-0 leading-6">
                <FormattedMessage
                  id="app.footer.about"
                  values={{ link: renderEpubLibraryLink }}
                />
              </p>
              <p className="mt-2 mb-0 leading-6">
                <FormattedMessage id="app.footer.consent" />
              </p>
              <div className="mt-3 flex flex-wrap justify-end gap-3">
                <a
                  className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
                  href="https://github.com/publira/epub-web"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <FormattedMessage id="app.footer.source" />
                </a>
                <button
                  className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
                  onClick={handleOpenTerms}
                  type="button"
                >
                  <FormattedMessage id="terms.title" />
                </button>
                <button
                  className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
                  onClick={handleOpenPrivacy}
                  type="button"
                >
                  <FormattedMessage id="privacy.title" />
                </button>
              </div>
            </div>
          </footer>
        </div>
      </EditorStateProvider>
    </QueryClientProvider>
  );
};
