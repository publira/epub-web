// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageSwitcher } from "./language-switcher";
import { TestIntlProvider } from "./test-intl-provider";

const links = vi.hoisted(() => ({
  props: [] as { hrefLang?: string; prefetch?: unknown }[],
}));

// Records the props of each link, then renders the real one.
vi.mock(import("next/link"), async (importOriginal) => {
  const actual = await importOriginal();
  const RealLink = actual.default;
  const RecordingLink = ((props: Parameters<typeof RealLink>[0]) => {
    links.props.push(props);
    return createElement(RealLink, props);
  }) as typeof RealLink;

  return { ...actual, default: RecordingLink };
});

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
    links.props = [];
  });

  it("never prefetches a language, since proxy.go remembers the ?lang= of each request", () => {
    render(
      <TestIntlProvider locale="en">
        <LanguageSwitcher />
      </TestIntlProvider>
    );

    const languageLinks = links.props.filter(
      (props) => props.hrefLang !== undefined
    );

    expect(languageLinks.length).toBeGreaterThan(0);
    expect(
      languageLinks.every((props) => props.prefetch === false)
    ).toBeTruthy();
  });

  it("offers each catalog's language as a link in a popover menu", () => {
    window.history.replaceState(null, "", "/?mode=extract");

    render(
      <TestIntlProvider locale="en">
        <LanguageSwitcher />
      </TestIntlProvider>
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
  });
});
