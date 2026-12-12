import type { Viewport } from "next";
import type { ReactNode } from "react";

import { LocaleProvider } from "#components/i18n/locale-provider";
import { getAppIntl } from "#lib/i18n";
import { getRequestLocale } from "#lib/locale";

import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#f5f5f2",
};

interface RootLayoutProps {
  children: ReactNode;
}

const RootLayout = async ({ children }: RootLayoutProps) => {
  const { locale } = await getRequestLocale();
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
