// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { localeCookieName, localeStorageKey } from "#lib/i18n";

import { LocaleProvider } from "./locale-provider";

const navigation = vi.hoisted(() => ({ refresh: vi.fn<() => void>() }));

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: navigation.refresh }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

describe("locale provider", () => {
  afterEach(() => {
    cleanup();
    navigation.refresh.mockClear();
    window.localStorage.clear();
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
  });

  it("moves a language stored in localStorage into the cookie and fetches the page in it", () => {
    window.localStorage.setItem(localeStorageKey, "ja");

    render(<LocaleProvider locale="en">{null}</LocaleProvider>);

    expect(document.cookie).toContain(`${localeCookieName}=ja`);
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    expect(navigation.refresh).toHaveBeenCalledOnce();
  });

  it("keeps the language the server rendered from the cookie", () => {
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=en; Path=/`;
    window.localStorage.setItem(localeStorageKey, "ja");

    render(<LocaleProvider locale="en">{null}</LocaleProvider>);

    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    expect(navigation.refresh).not.toHaveBeenCalled();
  });
});
