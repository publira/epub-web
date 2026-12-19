import type { Viewport } from "next";

import { ClientMessagesProvider } from "#components/i18n/client-messages";
import { StoredLocaleMigration } from "#components/i18n/stored-locale-migration";
import { interfaceLocales } from "#lib/i18n";
import { getPageLocale } from "#lib/locale";
import { getMessages } from "#lib/server-i18n";
import { loadMessages } from "#locales/catalogs";
import { selectClientMessages } from "#locales/client";

import "../globals.css";

export const viewport: Viewport = {
  themeColor: "#f5f5f2",
};

export const generateStaticParams = () =>
  interfaceLocales.map((locale) => ({ locale }));

const RootLayout = async ({ children }: LayoutProps<"/[locale]">) => {
  const locale = await getPageLocale();
  const [t, catalog] = await Promise.all([
    getMessages(locale),
    loadMessages(locale),
  ]);

  return (
    <html lang={locale}>
      <body>
        <noscript>
          <div className="noscript-card">
            <p className="noscript-title">{t("noscript.title")}</p>
            <p className="noscript-body">{t("noscript.body")}</p>
          </div>
        </noscript>
        <ClientMessagesProvider
          locale={locale}
          messages={selectClientMessages(catalog)}
        >
          <StoredLocaleMigration />
          {children}
        </ClientMessagesProvider>
      </body>
    </html>
  );
};

export default RootLayout;
