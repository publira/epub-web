// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";

import { ModeTabPanel, ModeTabs, ModeTabsProvider } from "./mode-tabs";

const navigation = vi.hoisted(() => ({ segment: null as string | null }));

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
  useSelectedLayoutSegment: () => navigation.segment,
}));

const renderModeTabPanel = (locale: "en" | "ja" = "en") =>
  render(
    <TestIntlProvider locale={locale}>
      <ModeTabsProvider>
        <ModeTabs />
        <ModeTabPanel>
          <p>Mode page</p>
        </ModeTabPanel>
      </ModeTabsProvider>
    </TestIntlProvider>
  );

describe("mode tabs", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    navigation.segment = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the page of the build mode under its selected tab", () => {
    renderModeTabPanel();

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

    renderModeTabPanel();

    expect(
      screen
        .getByRole("tab", { name: "EPUB to images" })
        .getAttribute("aria-selected")
    ).toBe("true");
  });

  it("gives the selected and unselected tabs distinct background classes", () => {
    renderModeTabPanel();

    const selected = screen.getByRole("tab", { selected: true });
    const unselected = screen.getByRole("tab", { selected: false });

    expect(selected.classList).toContain("bg-accent");
    expect(selected.classList).not.toContain("bg-card");
    expect(unselected.classList).toContain("bg-card");
    expect(unselected.classList).not.toContain("bg-accent");
  });

  it("moves between the tabs with the arrow keys", () => {
    renderModeTabPanel();
    const build = screen.getByRole("tab", { name: "Images to EPUB" });
    const extract = screen.getByRole("tab", { name: "EPUB to images" });

    build.focus();
    fireEvent.keyDown(build, { key: "ArrowRight" });

    expect(document.activeElement).toBe(extract);

    fireEvent.keyDown(extract, { key: "ArrowRight" });

    expect(document.activeElement).toBe(build);

    fireEvent.keyDown(build, { key: "ArrowLeft" });

    expect(document.activeElement).toBe(extract);
  });

  it("links each tab to its mode, keeping the other parameters", () => {
    window.history.replaceState(null, "", "/?lang=ja&mode=extract");
    navigation.segment = "extract";

    renderModeTabPanel("ja");

    expect([
      screen.getByRole("tab", { name: "画像からEPUB" }).getAttribute("href"),
      screen.getByRole("tab", { name: "EPUBから画像" }).getAttribute("href"),
    ]).toStrictEqual(["?lang=ja", "?lang=ja&mode=extract"]);
  });
});
