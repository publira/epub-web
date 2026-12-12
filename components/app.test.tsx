// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "#lib/config";
import { localeCookieName, localeStorageKey } from "#lib/i18n";
import type { Mode } from "#lib/mode";

import { App } from "./app";
import { LocaleProvider } from "./i18n/locale-provider";

vi.mock(import("./build/build-form"), () => ({
  BuildForm: () => <p>Build form</p>,
  BuildFormSkeleton: () => <p>Build form loading</p>,
}));

vi.mock(import("./extract/extract-form"), () => ({
  ExtractForm: () => <p>Extract form</p>,
}));

// Outside the Next.js router, the URL is the window's.
vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePathname: () => window.location.pathname,
  useSearchParams: () =>
    new URLSearchParams(window.location.search) as ReturnType<
      typeof import("next/navigation").useSearchParams
    >,
}));

const config: AppConfig = {
  maxAssetBytes: 0,
  maxImageLongEdge: 0,
  maxImagePixels: 0,
  maxPages: 0,
  maxUploadMB: 0,
  requestTimeoutMs: 0,
  supportedLanguages: ["ja", "en"],
};

// The mode and the limits stream in, so the render waits for them inside act.
const renderApp = async (
  initialLocale: "en" | "ja" = "en",
  initialMode: Mode = "build"
) => {
  const configPromise = Promise.resolve(config);
  const modePromise = Promise.resolve(initialMode);
  await act(async () => {
    render(
      <LocaleProvider initialLocale={initialLocale}>
        <App config={configPromise} mode={modePromise} />
      </LocaleProvider>
    );
    await Promise.all([configPromise, modePromise]);
  });
};

const clearLocaleCookie = () => {
  // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
  document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
};

describe("application shell", () => {
  let showModal: ReturnType<typeof vi.fn>;
  let hidePopover: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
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
    vi.restoreAllMocks();
    window.localStorage.clear();
    clearLocaleCookie();
  });

  it("shows the header and a placeholder for the forms until the request's mode and limits arrive", () => {
    render(
      <LocaleProvider initialLocale="en">
        <App
          config={Promise.withResolvers<AppConfig>().promise}
          mode={Promise.withResolvers<Mode>().promise}
        />
      </LocaleProvider>
    );

    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.getByText("Build form loading")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("shows build mode by default and updates the URL when switching modes", async () => {
    await renderApp();

    const buildTab = screen.getByRole("tab", { name: "Images to EPUB" });
    const extractTab = screen.getByRole("tab", { name: "EPUB to images" });
    const buildPanel = document.querySelector("#panel-build");
    const extractPanel = document.querySelector("#panel-extract");

    expect([
      buildTab.getAttribute("aria-selected"),
      extractTab.getAttribute("aria-selected"),
      buildPanel?.hasAttribute("hidden"),
      extractPanel?.hasAttribute("hidden"),
    ]).toStrictEqual(["true", "false", false, true]);

    fireEvent.click(extractTab);

    expect([
      buildTab.getAttribute("aria-selected"),
      extractTab.getAttribute("aria-selected"),
      buildPanel?.hasAttribute("hidden"),
      extractPanel?.hasAttribute("hidden"),
    ]).toStrictEqual(["false", "true", true, false]);
    expect(new URL(window.location.href).searchParams.get("mode")).toBe(
      "extract"
    );
  });

  it("starts from the mode the server read from the query string", async () => {
    window.history.replaceState(null, "", "/?mode=extract");

    await renderApp("en", "extract");

    expect(
      screen
        .getByRole("tab", { name: "EPUB to images" })
        .getAttribute("aria-selected")
    ).toBe("true");
    expect(
      document.querySelector("#panel-build")?.hasAttribute("hidden")
    ).toBeTruthy();
  });

  it("opens the corresponding policy dialog from the footer", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Terms of Use" }));
    const termsDialog = document.querySelector(
      '[aria-labelledby="terms-dialog-title"]'
    );
    expect(termsDialog?.hasAttribute("open")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Privacy Policy" }));
    const privacyDialog = document.querySelector(
      '[aria-labelledby="privacy-dialog-title"]'
    );
    expect(privacyDialog?.hasAttribute("open")).toBeTruthy();
    expect(showModal).toHaveBeenCalledTimes(2);
  });

  it("switches every string to Japanese without a reload", async () => {
    await renderApp();

    expect(document.documentElement.lang).toBe("en");

    fireEvent.click(
      await screen.findByRole("button", { name: "Display language" })
    );
    fireEvent.click(screen.getByRole("link", { hidden: true, name: "日本語" }));

    expect(screen.getByRole("tab", { name: "画像からEPUB" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "利用規約" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("ja");
    expect(document.title).toBe("EPUB Web | 画像・EPUB変換");
  });

  it("remembers the language picked in the switcher", async () => {
    await renderApp("ja");

    fireEvent.click(await screen.findByRole("button", { name: "表示言語" }));
    fireEvent.click(
      screen.getByRole("link", { hidden: true, name: "English" })
    );

    expect(screen.getByRole("tab", { name: "Images to EPUB" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Display language" }));
    expect(
      screen
        .getByRole("link", { hidden: true, name: "English" })
        .getAttribute("aria-current")
    ).toBe("true");
    expect(document.cookie).toContain(`${localeCookieName}=en`);
    expect(new URL(window.location.href).searchParams.get("lang")).toBe("en");
  });

  it("moves a language stored by an earlier version into the cookie", async () => {
    window.localStorage.setItem(localeStorageKey, "ja");

    await renderApp("en");

    expect(screen.getByRole("tab", { name: "画像からEPUB" })).toBeTruthy();
    expect(document.cookie).toContain(`${localeCookieName}=ja`);
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
    // The stored choice was not named in the URL, so it stays out of it.
    expect(new URL(window.location.href).searchParams.has("lang")).toBeFalsy();
  });

  it("keeps the language the server rendered from the cookie", async () => {
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=en; Path=/`;
    window.localStorage.setItem(localeStorageKey, "ja");

    await renderApp("en");

    expect(screen.getByRole("tab", { name: "Images to EPUB" })).toBeTruthy();
    expect(window.localStorage.getItem(localeStorageKey)).toBeNull();
  });

  it("offers each catalog's language as a link in a popover menu", async () => {
    window.history.replaceState(null, "", "/?mode=extract");
    await renderApp("en", "extract");

    const trigger = await screen.findByRole("button", {
      name: "Display language",
    });
    const menu = document.querySelector(
      `#${CSS.escape(trigger.getAttribute("popovertarget") ?? "")}`
    );
    const japanese = screen.getByRole("link", { hidden: true, name: "日本語" });

    expect(menu?.getAttribute("popover")).toBe("auto");
    expect(menu?.contains(japanese)).toBeTruthy();
    expect([
      japanese.getAttribute("href"),
      japanese.getAttribute("hreflang"),
    ]).toStrictEqual(["?mode=extract&lang=ja", "ja"]);

    fireEvent.click(japanese);

    expect(hidePopover).toHaveBeenCalledOnce();
  });
});
