import type { Metadata } from "next";

import { getAppIntl, interfaceLocales } from "./i18n";
import type { Locale } from "./i18n";

interface PageMetadataOptions {
  /** True when `?lang=` named the language, which the canonical URL then keeps. */
  explicit: boolean;
  locale: Locale;
  /** `EPUB_WEB_PUBLIC_URL`, or "" for root-relative links. */
  publicURL: string;
  /** The page's path, such as "/". */
  path: string;
}

const withLang = (pageURL: string, locale: Locale) =>
  `${pageURL}?lang=${encodeURIComponent(locale)}`;

/**
 * The localized title, description, and Open Graph tags of a page, with its
 * canonical URL and an hreflang alternate for every interface language.
 */
export const getPageMetadata = ({
  explicit,
  locale,
  path,
  publicURL,
}: PageMetadataOptions): Metadata => {
  const intl = getAppIntl(locale);
  const title = intl.formatMessage({ id: "document.title" });
  const description = intl.formatMessage({ id: "document.description" });
  const pageURL = `${publicURL}${path}`;

  return {
    alternates: {
      canonical: explicit ? withLang(pageURL, locale) : pageURL,
      languages: {
        ...Object.fromEntries(
          interfaceLocales.map((option) => [option, withLang(pageURL, option)])
        ),
        // Without ?lang= the language comes from the browser.
        "x-default": pageURL,
      },
    },
    description,
    openGraph: {
      alternateLocale: interfaceLocales
        .filter((option) => option !== locale)
        .map((option) =>
          getAppIntl(option).formatMessage({ id: "document.ogLocale" })
        ),
      description,
      locale: intl.formatMessage({ id: "document.ogLocale" }),
      title,
      type: "website",
    },
    title,
    twitter: {
      card: "summary",
      description,
      title,
    },
  };
};
