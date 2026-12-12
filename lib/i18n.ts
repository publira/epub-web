import type { IntlShape, PrimitiveType } from "react-intl";
import { createIntl, createIntlCache } from "react-intl/server";

import { catalogs } from "#locales";
import type { MessageId } from "#locales";

/** A language with a catalog in `locales/`, such as `en`. */
export type Locale = string;

export const defaultLocale: Locale = "en";

export const localeQueryParam = "lang";

/** The cookie `proxy.go` reads the visitor's earlier choice from. */
export const localeCookieName = "epub-web-locale";

const localeCookieMaxAge = 365 * 24 * 60 * 60;

/** The localStorage key `migrateStoredLocale` moves into the cookie. */
export const localeStorageKey = "epub-web-locale";

/**
 * Text formatted at render time rather than when it is produced, so a message
 * kept in state follows a later locale switch.
 */
export type LocalizedText = (intl: IntlShape) => string;

export const localized =
  (id: MessageId, values?: Record<string, PrimitiveType>): LocalizedText =>
  (intl) =>
    intl.formatMessage({ id }, values);

const isLocale = (value: string): value is Locale =>
  Object.hasOwn(catalogs, value);

/**
 * Maps a BCP 47 tag such as `ja-JP` to a locale with a catalog by its primary
 * language subtag.
 */
export const matchLocale = (tag: string | null | undefined): Locale | null => {
  const language = tag?.trim().toLowerCase().split(/[-_]/u)[0] ?? "";
  return isLocale(language) ? language : null;
};

/** Every language with a catalog, the default first. */
export const interfaceLocales: readonly Locale[] = Object.keys(
  catalogs
).toSorted(
  (a, b) =>
    Number(b === defaultLocale) - Number(a === defaultLocale) ||
    a.localeCompare(b)
);

/** Remembers an explicit choice for later visits, where `proxy.go` reads it. */
export const persistLocale = (locale: Locale) => {
  // oxlint-disable-next-line unicorn/no-document-cookie -- the Cookie Store API is not in every supported browser.
  document.cookie = `${localeCookieName}=${encodeURIComponent(locale)}; Path=/; Max-Age=${localeCookieMaxAge}; SameSite=Lax`;
};

/**
 * Moves a choice stored in localStorage into the cookie, once, and returns it
 * so the page can switch to it. A cookie that is already there wins, since
 * `proxy.go` rendered the page from it.
 */
export const migrateStoredLocale = (): Locale | null => {
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(localeStorageKey);
    window.localStorage.removeItem(localeStorageKey);
  } catch {
    // Storage can be unavailable (privacy mode, blocked site data).
    return null;
  }

  const locale = matchLocale(stored);
  const hasCookie = document.cookie
    .split(";")
    .some((entry) => entry.trim().startsWith(`${localeCookieName}=`));
  if (locale === null || hasCookie) {
    return null;
  }

  persistLocale(locale);
  return locale;
};

/** Reflects a locale chosen in the page in `?lang=`, keeping the other parameters. */
export const replaceLocaleQueryParam = (locale: Locale) => {
  const url = new URL(window.location.href);
  url.searchParams.set(localeQueryParam, locale);
  window.history.replaceState(window.history.state, "", url);
};

const intlCache = createIntlCache();
const intls = new Map<Locale, IntlShape>();

/** Returns one shared `IntlShape` per locale, so its identity is stable across renders. */
export const getAppIntl = (locale: Locale): IntlShape => {
  let intl = intls.get(locale);
  if (!intl) {
    intl = createIntl(
      { defaultLocale, locale, messages: catalogs[locale] },
      intlCache
    );
    intls.set(locale, intl);
  }

  return intl;
};

/** Keeps the document's language, title, and description in the current locale. */
export const applyDocumentLocale = (intl: IntlShape) => {
  document.documentElement.lang = intl.locale;
  document.title = intl.formatMessage({ id: "document.title" });
  document
    .querySelector('meta[name="description"]')
    ?.setAttribute(
      "content",
      intl.formatMessage({ id: "document.description" })
    );
};

/**
 * Picks the EPUB metadata language that matches the interface locale, or the
 * first supported language when the server does not offer it.
 */
export const resolveEpubLanguage = (
  locale: Locale,
  supportedLanguages: readonly string[]
): string =>
  supportedLanguages.find((code) => matchLocale(code) === locale) ??
  supportedLanguages[0] ??
  locale;
