import type { ReactNode } from "react";

import type { Locale } from "#locales";
import { locales } from "#locales";
import { selectClientMessages } from "#locales/client";
import type { ClientCatalog } from "#locales/client";
import { loadMessages } from "#locales/test-catalogs";

import { ClientMessagesProvider } from "./client-messages";

const catalogs = Object.fromEntries(
  await Promise.all(
    locales.map(async (locale) => [
      locale,
      selectClientMessages(await loadMessages(locale)),
    ])
  )
) as Record<Locale, ClientCatalog>;

interface TestIntlProviderProps {
  children: ReactNode;
  locale?: Locale;
}

/** Gives a component under test the selected messages, as the root layout does. */
export const TestIntlProvider = ({
  children,
  locale = "en",
}: TestIntlProviderProps) => (
  <ClientMessagesProvider locale={locale} messages={catalogs[locale]}>
    {children}
  </ClientMessagesProvider>
);
