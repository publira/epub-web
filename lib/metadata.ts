import type { Metadata } from "next";

import type { Locale } from "#locales";

import { getPublicURL } from "./config";
import { interfaceLocales, matchLocale } from "./i18n";
import { getPageLocale } from "./locale";
import { getMessages } from "./server-i18n";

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
export const getPageMetadata = async ({
  explicit,
  locale,
  path,
  publicURL,
}: PageMetadataOptions): Promise<Metadata> => {
  const [t, alternateLocale] = await Promise.all([
    getMessages(locale),
    Promise.all(
      interfaceLocales
        .filter((option) => option !== locale)
        .map(async (option) => (await getMessages(option))("document.ogLocale"))
    ),
  ]);
  const title = t("document.title");
  const description = t("document.description");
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
      alternateLocale,
      description,
      locale: t("document.ogLocale"),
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
