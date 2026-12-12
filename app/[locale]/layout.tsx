import type { Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";

import { StoredLocaleMigration } from "#components/i18n/stored-locale-migration";
import { interfaceLocales } from "#lib/i18n";

import "../globals.css";

export const viewport: Viewport = {
  themeColor: "#f5f5f2",
};

export const generateStaticParams = () =>
  interfaceLocales.map((locale) => ({ locale }));

const RootLayout = async ({ children }: LayoutProps<"/[locale]">) => {
  const [locale, t] = await Promise.all([getLocale(), getTranslations()]);

  return (
    <html lang={locale}>
      <body>
        <noscript>
          <div className="noscript-card">
            <p className="noscript-title">{t("noscript.title")}</p>
            <p className="noscript-body">{t("noscript.body")}</p>
          </div>
        </noscript>
        {/* Client Components get the catalog of the page's language only. */}
        <NextIntlClientProvider>
          <StoredLocaleMigration />
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
};

export default RootLayout;
