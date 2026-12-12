import { createFormatter, createTranslator } from "next-intl";
import type {
  Locale,
  MessageKeys,
  Messages,
  NestedKeyOf,
  TranslationValues,
  useFormatter,
  useTranslations,
} from "next-intl";

import { locales } from "#locales";

export const defaultLocale: Locale = "en";

export const localeQueryParam = "lang";

/** The cookie `proxy.go` reads the visitor's earlier choice from. */
export const localeCookieName = "epub-web-locale";

const localeCookieMaxAge = 365 * 24 * 60 * 60;

/** The localStorage key `migrateStoredLocale` moves into the cookie. */
export const localeStorageKey = "epub-web-locale";

/** A key of a message in the catalogs, such as `app.heading`. */
export type MessageKey = MessageKeys<Messages, NestedKeyOf<Messages>>;

/** What formats text in the page's language. */
export interface AppIntl {
  readonly format: ReturnType<typeof useFormatter>;
  readonly t: ReturnType<typeof useTranslations<never>>;
}

/** An `AppIntl` outside React, such as in a test. */
export const createAppIntl = (locale: Locale, messages: Messages): AppIntl => ({
  format: createFormatter({ locale }),
  t: createTranslator({ locale, messages }),
});

/**
 * Text formatted at render time rather than when it is produced, so a message
 * kept in state follows a later locale switch.
 */
export type LocalizedText = (intl: AppIntl) => string;

export const localized =
  (key: MessageKey, values?: TranslationValues): LocalizedText =>
  ({ t }) =>
    t(key, values);

const isLocale = (value: string): value is Locale =>
  (locales as readonly string[]).includes(value);

/**
 * Maps a BCP 47 tag such as `ja-JP` to a locale with a catalog by its primary
 * language subtag.
 */
export const matchLocale = (tag: string | null | undefined): Locale | null => {
  const language = tag?.trim().toLowerCase().split(/[-_]/u)[0] ?? "";
  return isLocale(language) ? language : null;
};

/** Every language with a catalog, the default first. */
export const interfaceLocales: readonly Locale[] = locales.toSorted(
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
