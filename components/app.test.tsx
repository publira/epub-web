// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localeCookieName, localeStorageKey } from "#lib/i18n";

import { App } from "./app";
import { LocaleProvider } from "./i18n/locale-provider";

const navigation = vi.hoisted(() => ({
  refresh: vi.fn<() => void>(),
  segment: null as string | null,
}));

// Outside the Next.js router, the URL is the window's.
vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: navigation.refresh }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
  useSearchParams: () =>
    new URLSearchParams(window.location.search) as ReturnType<
      typeof import("next/navigation").useSearchParams
    >,
  useSelectedLayoutSegment: () => navigation.segment,
}));

const renderApp = (locale: "en" | "ja" = "en") =>
  render(
    <LocaleProvider locale={locale}>
      <App>
        <p>Mode page</p>
      </App>
    </LocaleProvider>
  );

const clearLocaleCookie = () => {
  // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
  document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
};

describe("application shell", () => {
  let showModal: ReturnType<typeof vi.fn>;
  let hidePopover: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    navigation.segment = null;
    showModal = vi.fn<(this: HTMLDialogElement) => void>(function showDialog(
      this: HTMLDialogElement
    ) {
      this.setAttribute("open", "");
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: showModal,
      writable: true,
    });
    // jsdom has no Popover API and treats every popover as hidden, so the
    // tests query the menu links with `hidden: true`.
    hidePopover = vi.fn<() => void>();
    Object.defineProperty(HTMLElement.prototype, "hidePopover", {
      configurable: true,
      value: hidePopover,
      writable: true,
    });
  });

  afterEach(() => {
    cleanup();
    navigation.refresh.mockClear();
    vi.restoreAllMocks();
    window.localStorage.clear();
    clearLocaleCookie();
  });

  it("shows the page of the build mode under its selected tab", () => {
    renderApp();

    const buildTab = screen.getByRole("tab", { name: "Images to EPUB" });
    const extractTab = screen.getByRole("tab", { name: "EPUB to images" });

    expect([
      buildTab.getAttribute("aria-selected"),
      extractTab.getAttribute("aria-selected"),
      screen.getByRole("tabpanel", { name: "Images to EPUB" }).textContent,
      buildTab.getAttribute("aria-controls"),
    ]).toStrictEqual([
      "true",
      "false",
      "Mode page",
      screen.getByRole("tabpanel").id,
    ]);
  });

  it("selects the extract tab on the extract page", () => {
    navigation.segment = "extract";

    renderApp();

    expect(
      screen
        .getByRole("tab", { name: "EPUB to images" })
        .getAttribute("aria-selected")
    ).toBe("true");
  });

  it("links each tab to its mode, keeping the other parameters", () => {
    window.history.replaceState(null, "", "/?lang=ja&mode=extract");
    navigation.segment = "extract";

    renderApp("ja");

    expect([
      screen.getByRole("tab", { name: "画像からEPUB" }).getAttribute("href"),
      screen.getByRole("tab", { name: "EPUBから画像" }).getAttribute("href"),
    ]).toStrictEqual(["?lang=ja", "?lang=ja&mode=extract"]);
  });

  it("opens the corresponding policy dialog from the footer", () => {
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Terms of Use" }));
    expect(
      screen.getByRole("dialog", { name: "Terms of Use" }).hasAttribute("open")
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
    expect(
      screen
        .getByRole("dialog", { name: "Privacy Policy" })
        .hasAttribute("open")
    ).toBeTruthy();
    expect(showModal).toHaveBeenCalledTimes(2);
  });

  it("offers each catalog's language as a link in a popover menu", () => {
    window.history.replaceState(null, "", "/?mode=extract");

    renderApp();

    const trigger = screen.getByRole("button", { name: "Display language" });
    const menu = document.querySelector(
      `#${CSS.escape(trigger.getAttribute("popovertarget") ?? "")}`
    );
    const english = screen.getByRole("link", { hidden: true, name: "English" });
    const japanese = screen.getByRole("link", { hidden: true, name: "日本語" });

    expect(menu?.getAttribute("popover")).toBe("auto");
    expect(menu?.contains(japanese)).toBeTruthy();
    expect([
      english.getAttribute("aria-current"),
      japanese.getAttribute("href"),
      japanese.getAttribute("hreflang"),
    ]).toStrictEqual(["true", "?mode=extract&lang=ja", "ja"]);

    fireEvent.click(japanese);

    expect(hidePopover).toHaveBeenCalledOnce();
  });

  it("moves a language stored in localStorage into the cookie and fetches the page in it", () => {
    window.localStorage.setItem(localeStorageKey, "ja");

    renderApp();

    expect(document.cookie).toContain(`${localeCookieName}=ja`);
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    expect(navigation.refresh).toHaveBeenCalledOnce();
  });

  it("keeps the language the server rendered from the cookie", () => {
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=en; Path=/`;
    window.localStorage.setItem(localeStorageKey, "ja");

    renderApp();

    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    expect(navigation.refresh).not.toHaveBeenCalled();
  });
});
