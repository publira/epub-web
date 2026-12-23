// @vitest-environment jsdom

import { readdir } from "node:fs/promises";

import { validateCatalogs } from "@publira/intl/validation";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import { loadMessages } from "#locales/test-catalogs";

import type { MessageKey } from "./i18n";
import {
  createAppIntl,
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

describe("locale catalogs", () => {
  it("offers every catalog file, with English first", async () => {
    const entries = await readdir("locales", { withFileTypes: true });
    const catalogFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .toSorted();

    expect(interfaceLocales[0]).toBe("en");
    expect(
      interfaceLocales.map((locale) => `${locale}.json`).toSorted()
    ).toStrictEqual(catalogFiles);
  }, 1000);

  it("validates MF2 syntax, message keys, and variables against English", async () => {
    const catalogs = Object.fromEntries(
      await Promise.all(
        interfaceLocales.map(async (locale) => [
          locale,
          await loadMessages(locale),
        ])
      )
    );

    expect(validateCatalogs(catalogs)).toStrictEqual([]);
  }, 1000);

  it("types client messages against the selected catalog", () => {
    expectTypeOf<"app.modeTabs.label">().toExtend<MessageKey>();
    expectTypeOf<"app.modeTabs.typo">().not.toExtend<MessageKey>();
    expectTypeOf<"app.footer.about">().not.toExtend<MessageKey>();
  }, 1000);

  it("preserves numeric formatting and plural selection", async () => {
    const en = createAppIntl("en", await loadMessages("en")).t;
    const ja = createAppIntl("ja", await loadMessages("ja")).t;

    expect(en("build.selectedCount", { count: 1 })).toBe("Selected: 1 file");
    expect(en("build.selectedCount", { count: 1234 })).toBe(
      "Selected: 1,234 files"
    );
    expect(ja("build.selectedCount", { count: 1234 })).toBe(
      "選択中: 1,234 ファイル"
    );
    expect(ja("gallery.transferred", { count: 1234 })).toBe(
      "1234 枚の画像を作成モードに追加しました。"
    );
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
