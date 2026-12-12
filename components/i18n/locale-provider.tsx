"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { RawIntlProvider, useIntl } from "react-intl";

import {
  defaultLocale,
  getAppIntl,
  matchLocale,
  migrateStoredLocale,
} from "#lib/i18n";
import type { Locale } from "#lib/i18n";

interface LocaleProviderProps {
  children: ReactNode;
  /** The language of the app/[locale] segment the page renders. */
  locale: Locale;
}

export const LocaleProvider = ({ children, locale }: LocaleProviderProps) => {
  const router = useRouter();

  // A choice found in localStorage moves into the cookie, and the page is
  // fetched again, which proxy.go then renders in it.
  useEffect(() => {
    if (migrateStoredLocale() !== null) {
      router.refresh();
    }
  }, [router]);

  return (
    <RawIntlProvider value={getAppIntl(locale)}>{children}</RawIntlProvider>
  );
};

export const useLocale = (): Locale =>
  matchLocale(useIntl().locale) ?? defaultLocale;
