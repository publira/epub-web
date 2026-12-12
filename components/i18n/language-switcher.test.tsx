// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localeCookieName } from "#lib/i18n";

import { LanguageSwitcher } from "./language-switcher";
import { LocaleProvider } from "./locale-provider";

// Outside the Next.js router, the URL is the window's.
vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
  useSearchParams: () =>
    new URLSearchParams(window.location.search) as ReturnType<
      typeof import("next/navigation").useSearchParams
    >,
}));

describe("language switcher", () => {
  let hidePopover: ReturnType<typeof vi.fn>;

  beforeEach(() => {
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
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
  });

  it("offers each catalog's language as a link in a popover menu and remembers the one picked", () => {
    window.history.replaceState(null, "", "/?mode=extract");

    render(
      <LocaleProvider locale="en">
        <LanguageSwitcher />
      </LocaleProvider>
    );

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
    expect(document.cookie).toContain(`${localeCookieName}=ja`);
  });
});
