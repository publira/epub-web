"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Activity, Suspense, use, useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import type { AppConfig } from "#lib/config";
import { AppConfigContext, useSearchParamsState } from "#lib/hooks";
import { defaultMode } from "#lib/mode";
import type { Mode } from "#lib/mode";

import { BuildForm, BuildFormSkeleton } from "./build/build-form";
import { ExtractForm } from "./extract/extract-form";
import { LanguageSwitcher } from "./i18n/language-switcher";
import { PrivacyDialog } from "./privacy-dialog";
import { TermsDialog } from "./terms-dialog";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Skeleton } from "./ui/skeleton";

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

interface ModePanelsProps {
  /** The limits the server read from its environment for this request. */
  config: Promise<AppConfig>;
  /** The mode named by `?mode=`. */
  mode: Promise<Mode>;
}

const ModePanels = ({ config, mode: initialMode }: ModePanelsProps) => {
  const intl = useIntl();
  const [mode, setMode] = useSearchParamsState(
    "mode",
    use(initialMode),
    defaultMode
  );

  const handleBuildMode = () => setMode("build");
  const handleExtractMode = () => setMode("extract");

  return (
    <AppConfigContext value={use(config)}>
      <div
        className="grid grid-cols-2 gap-2"
        role="tablist"
        aria-label={intl.formatMessage({ id: "app.modeTabs.label" })}
      >
        <Button
          id="tab-build"
          type="button"
          variant="tab"
          active={mode === "build"}
          onClick={handleBuildMode}
          role="tab"
          aria-selected={mode === "build"}
          aria-controls="panel-build"
          tabIndex={mode === "build" ? 0 : -1}
        >
          <FormattedMessage id="app.modeTabs.build" />
        </Button>
        <Button
          id="tab-extract"
          type="button"
          variant="tab"
          active={mode === "extract"}
          onClick={handleExtractMode}
          role="tab"
          aria-selected={mode === "extract"}
          aria-controls="panel-extract"
          tabIndex={mode === "extract" ? 0 : -1}
        >
          <FormattedMessage id="app.modeTabs.extract" />
        </Button>
      </div>

      <div
        id="panel-build"
        className="min-w-0"
        role="tabpanel"
        aria-labelledby="tab-build"
        hidden={mode !== "build"}
        tabIndex={0}
      >
        <Activity mode={mode === "build" ? "visible" : "hidden"}>
          <BuildForm />
        </Activity>
      </div>

      <div
        id="panel-extract"
        className="min-w-0"
        role="tabpanel"
        aria-labelledby="tab-extract"
        hidden={mode !== "extract"}
        tabIndex={0}
      >
        <Activity mode={mode === "extract" ? "visible" : "hidden"}>
          <ExtractForm />
        </Activity>
      </div>
    </AppConfigContext>
  );
};

const ModePanelsSkeleton = () => (
  <>
    <div className="grid grid-cols-2 gap-2">
      <Skeleton className="h-10" />
      <Skeleton className="h-10" />
    </div>
    <BuildFormSkeleton />
  </>
);

export const App = ({ config, mode }: ModePanelsProps) => {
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

          <Suspense fallback={<ModePanelsSkeleton />}>
            <ModePanels config={config} mode={mode} />
          </Suspense>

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
    </QueryClientProvider>
  );
};
