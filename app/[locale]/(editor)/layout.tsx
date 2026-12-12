import { connection } from "next/server";
import type { ReactNode } from "react";

import { EditorProviders } from "#components/editor/editor-providers";
import { ModeTabPanel } from "#components/editor/mode-tabs";
import { LanguageSwitcher } from "#components/i18n/language-switcher";
import { PolicyLinks } from "#components/policy-links";
import { Badge } from "#components/ui/badge";
import { Card } from "#components/ui/card";
import { getAppConfig } from "#lib/config";
import { getAppIntl } from "#lib/i18n";
import { getPageLocale } from "#lib/locale";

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

// The limits come from the environment of the running server. The page is
// prerendered without them, and only the parts that show them wait.
const EditorLayout = async ({ children }: LayoutProps<"/[locale]">) => {
  const intl = getAppIntl(await getPageLocale());

  return (
    <EditorProviders config={connection().then(() => getAppConfig())}>
      <div className="flex min-h-dvh flex-col">
        <main className="mx-auto my-10 grid w-content flex-1 content-start gap-5 max-md:my-4 max-md:w-content-sm">
          <header>
            <Card className="p-fluid">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge>EPUB Web</Badge>
                <LanguageSwitcher />
              </div>
              <h1 className="mt-2 mb-3 text-hero font-medium">
                {intl.formatMessage({ id: "app.heading" })}
              </h1>
              <p className="m-0 leading-7">
                {intl.formatMessage({ id: "app.description" })}
              </p>
            </Card>
          </header>

          <ModeTabPanel>{children}</ModeTabPanel>
        </main>

        <footer className="pb-4">
          <div className="mx-auto w-content border border-border bg-surface px-4 py-4 text-sm text-muted-foreground max-md:w-content-sm">
            <p className="m-0 leading-6">
              {intl.formatMessage(
                { id: "app.footer.about" },
                { link: renderEpubLibraryLink }
              )}
            </p>
            <p className="mt-2 mb-0 leading-6">
              {intl.formatMessage({ id: "app.footer.consent" })}
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-3">
              <a
                className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
                href="https://github.com/publira/epub-web"
                rel="noopener noreferrer"
                target="_blank"
              >
                {intl.formatMessage({ id: "app.footer.source" })}
              </a>
              <PolicyLinks />
            </div>
          </div>
        </footer>
      </div>
    </EditorProviders>
  );
};

export default EditorLayout;
