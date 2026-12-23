import { formatRichMessage } from "@publira/intl/react";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { DraftRecovery } from "#components/editor/draft-recovery";
import { EditorProviders } from "#components/editor/editor-providers";
import {
  ModeTabPanel,
  ModeTabs,
  ModeTabsProvider,
} from "#components/editor/mode-tabs";
import { LanguageSwitcher } from "#components/i18n/language-switcher";
import { PolicyLinks } from "#components/policy-links";
import { Badge } from "#components/ui/badge";
import { InfoPopover } from "#components/ui/info-popover";
import { getAppConfig } from "#lib/config";
import { getMessages } from "#lib/server-i18n";

const renderEpubLibraryLink = (chunks: ReactNode) => (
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
  const t = await getMessages();

  return (
    <EditorProviders config={connection().then(() => getAppConfig())}>
      <ModeTabsProvider>
        <div className="flex min-h-dvh flex-col">
          <header className="border-b border-border bg-card">
            <div className="mx-auto flex w-content flex-wrap items-center gap-x-3 gap-y-2 py-2 max-md:w-content-sm">
              <Badge>EPUB Web</Badge>
              <div className="flex min-w-0 items-center gap-1">
                {/* The tabs say the same where there is no room for both. */}
                <h1 className="m-0 truncate text-base font-medium max-lg:sr-only">
                  {t("app.heading")}
                </h1>
                <InfoPopover label={t("common.infoFor", { topic: "EPUB Web" })}>
                  <p className="m-0">{t("app.description")}</p>
                </InfoPopover>
              </div>
              <div className="ml-auto max-sm:order-last max-sm:w-full">
                <ModeTabs />
              </div>
              <div className="flex max-sm:ml-auto">
                <LanguageSwitcher />
              </div>
            </div>
          </header>

          <main className="mx-auto my-5 grid w-content flex-1 content-start gap-5 max-md:w-content-sm">
            <DraftRecovery
              timeZone={new Intl.DateTimeFormat().resolvedOptions().timeZone}
            >
              <ModeTabPanel>{children}</ModeTabPanel>
            </DraftRecovery>
          </main>

          <footer className="pb-4">
            <div className="mx-auto w-content border border-border bg-surface px-4 py-4 text-sm text-muted-foreground max-md:w-content-sm">
              <p className="m-0 leading-6">
                {formatRichMessage(t, "app.footer.about", {
                  link: renderEpubLibraryLink,
                })}
              </p>
              <p className="mt-2 mb-0 leading-6">{t("app.footer.consent")}</p>
              <div className="mt-3 flex flex-wrap justify-end gap-3">
                <a
                  className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
                  href="https://github.com/publira/epub-web"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {t("app.footer.source")}
                </a>
                <PolicyLinks />
              </div>
            </div>
          </footer>
        </div>
      </ModeTabsProvider>
    </EditorProviders>
  );
};

export default EditorLayout;
