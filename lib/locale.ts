import type { Metadata } from "next";
import type { Locale } from "next-intl";
import { notFound } from "next/navigation";
import { locale as localeParam } from "next/root-params";

import { getPublicURL } from "./config";
import { interfaceLocales, matchLocale } from "./i18n";
import { getPageMetadata } from "./metadata";

/** The page's interface language, from the `[locale]` segment `proxy.go` rewrites to. */
export const getPageLocale = async (): Promise<Locale> => {
  const value = await localeParam();
  const locale = interfaceLocales.find((option) => option === value);
  if (locale === undefined) {
    notFound();
  }

  return locale;
};

/**
 * The metadata of the page at /, in both modes. The canonical URL keeps
 * `?lang=` when the request named the language.
 */
export const getEditorMetadata = async (
  searchParams: Promise<Record<string, string | string[] | undefined>>
): Promise<Metadata> => {
  const [locale, { lang }] = await Promise.all([getPageLocale(), searchParams]);

  return getPageMetadata({
    explicit: typeof lang === "string" && matchLocale(lang) === locale,
    locale,
    path: "/",
    publicURL: getPublicURL(),
  });
};
