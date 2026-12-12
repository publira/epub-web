import { notFound } from "next/navigation";
import { locale as localeParam } from "next/root-params";

import { interfaceLocales } from "./i18n";
import type { Locale } from "./i18n";

/** The page's interface language, from the `[locale]` segment `proxy.go` rewrites to. */
export const getPageLocale = async (): Promise<Locale> => {
  const value = await localeParam();
  const locale = interfaceLocales.find((option) => option === value);
  if (locale === undefined) {
    notFound();
  }

  return locale;
};
