import { afterEach, describe, expect, it, vi } from "vitest";

// @vitest-environment jsdom
import { loadMessages, locales } from "#locales";

import {
  interfaceLocales,
  localeCookieName,
  localeStorageKey,
  matchLocale,
  migrateStoredLocale,
  persistLocale,
  resolveEpubLanguage,
} from "./i18n";

const clearLocaleCookie = () => {
  // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
  document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
};

describe("locale helpers", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    clearLocaleCookie();
    vi.restoreAllMocks();
  });

  it("matches BCP 47 tags to locales with a catalog", () => {
    expect(matchLocale("ja-JP")).toBe("ja");
    expect(matchLocale("EN_gb")).toBe("en");
    expect(matchLocale("fr")).toBeNull();
    expect(matchLocale("constructor")).toBeNull();
    expect(matchLocale(null)).toBeNull();
  }, 1000);

  it("offers every catalog, the default first", () => {
    expect(interfaceLocales[0]).toBe("en");
    expect(interfaceLocales.toSorted()).toStrictEqual(locales.toSorted());
  }, 1000);

  it("remembers a choice in the cookie proxy.go reads", () => {
    persistLocale("ja");

    expect(document.cookie).toContain(`${localeCookieName}=ja`);
  }, 1000);

  it("moves a choice stored by an earlier version into the cookie", () => {
    window.localStorage.setItem(localeStorageKey, "ja-JP");

    expect(migrateStoredLocale()).toBe("ja");
    expect(document.cookie).toContain(`${localeCookieName}=ja`);
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    expect(migrateStoredLocale()).toBeNull();
  }, 1000);

  it("keeps the cookie over a choice stored by an earlier version", () => {
    persistLocale("en");
    window.localStorage.setItem(localeStorageKey, "ja");

    expect(migrateStoredLocale()).toBeNull();
    expect(document.cookie).toContain(`${localeCookieName}=en`);
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
  }, 1000);

  it("drops a stored language without a catalog", () => {
    window.localStorage.setItem(localeStorageKey, "fr");

    expect(migrateStoredLocale()).toBeNull();
    expect(document.cookie).not.toContain(localeCookieName);
  }, 1000);

  it("migrates nothing when storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(migrateStoredLocale()).toBeNull();
  }, 1000);
});

// The keys of a nested catalog, such as `app.heading`.
const getMessageKeys = (messages: object, prefix = ""): string[] =>
  Object.entries(messages).flatMap(([key, value]) =>
    typeof value === "string"
      ? [`${prefix}${key}`]
      : getMessageKeys(value as object, `${prefix}${key}.`)
  );

describe("locale catalogs", () => {
  it("gives every catalog the same message keys as English", async () => {
    const englishKeys = getMessageKeys(await loadMessages("en")).toSorted();

    expect(locales).toStrictEqual(expect.arrayContaining(["en", "ja"]));
    for (const locale of locales) {
      expect(
        getMessageKeys(await loadMessages(locale)).toSorted()
      ).toStrictEqual(englishKeys);
    }
  }, 1000);
});

describe("EPUB language default", () => {
  it("uses the interface language when the server supports it", () => {
    expect(resolveEpubLanguage("en", ["ja", "en"])).toBe("en");
    expect(resolveEpubLanguage("ja", ["en-US", "ja-JP"])).toBe("ja-JP");
  }, 1000);

  it("uses the first supported language otherwise", () => {
    expect(resolveEpubLanguage("en", ["ja", "fr"])).toBe("ja");
  }, 1000);
});
