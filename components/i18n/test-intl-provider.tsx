import { NextIntlClientProvider } from "next-intl";
import type { Locale, Messages } from "next-intl";
import type { ReactNode } from "react";

import { loadMessages, locales } from "#locales";

const catalogs = Object.fromEntries(
  await Promise.all(
    locales.map(async (locale) => [locale, await loadMessages(locale)])
  )
) as Record<Locale, Messages>;

interface TestIntlProviderProps {
  children: ReactNode;
  locale?: Locale;
}

/** Gives a component under test the catalog of `locale`, as the root layout does. */
export const TestIntlProvider = ({
  children,
  locale = "en",
}: TestIntlProviderProps) => (
  <NextIntlClientProvider
    locale={locale}
    messages={catalogs[locale]}
    timeZone="UTC"
  >
    {children}
  </NextIntlClientProvider>
);
