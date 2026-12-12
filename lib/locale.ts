import { headers } from "next/headers";

import { defaultLocale, matchLocale } from "./i18n";
import type { Locale } from "./i18n";

// Set by `proxy.go`, which replaces any value the client sent.
const localeHeader = "x-epub-web-locale";
const localeSourceHeader = "x-epub-web-locale-source";

export interface RequestLocale {
  /** True when `?lang=` named the language, which the canonical URL then keeps. */
  explicit: boolean;
  locale: Locale;
}

/** The interface language `proxy.go` negotiated for this request. */
export const getRequestLocale = async (): Promise<RequestLocale> => {
  const requestHeaders = await headers();
  const locale = matchLocale(requestHeaders.get(localeHeader));

  return {
    explicit:
      locale !== null && requestHeaders.get(localeSourceHeader) === "query",
    locale: locale ?? defaultLocale,
  };
};
