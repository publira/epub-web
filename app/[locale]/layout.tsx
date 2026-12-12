import type { Viewport } from "next";

import { LocaleProvider } from "#components/i18n/locale-provider";
import { getAppIntl, interfaceLocales } from "#lib/i18n";
import { getPageLocale } from "#lib/locale";

import "../globals.css";

export const viewport: Viewport = {
  themeColor: "#f5f5f2",
};

export const generateStaticParams = () =>
  interfaceLocales.map((locale) => ({ locale }));

const RootLayout = async ({ children }: LayoutProps<"/[locale]">) => {
  const locale = await getPageLocale();
  const intl = getAppIntl(locale);

  return (
    <html lang={locale}>
      <body>
        <noscript>
          <div className="noscript-card">
            <p className="noscript-title">
              {intl.formatMessage({ id: "noscript.title" })}
            </p>
            <p className="noscript-body">
              {intl.formatMessage({ id: "noscript.body" })}
            </p>
          </div>
        </noscript>
        <LocaleProvider initialLocale={locale}>{children}</LocaleProvider>
      </body>
    </html>
  );
};

export default RootLayout;
