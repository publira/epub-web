// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";
import { localeCookieName } from "#lib/i18n";
import type { Locale } from "#lib/i18n";

import { createDrafts, EditorStateProvider } from "../editor/editor-state";
import type { Drafts } from "../editor/editor-state";
import { LocaleProvider } from "../i18n/locale-provider";
import { BuildForm } from "./build-form";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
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

// A language switch navigates to another app/[locale] segment, which mounts
// the form again under the same editor state.
const buildFormTree = (
  locale: Locale,
  supportedLanguages: string[],
  drafts: Drafts
) => (
  <QueryClientProvider client={queryClient}>
    <EditorStateProvider drafts={drafts}>
      <AppConfigContext value={{ ...config, supportedLanguages }}>
        <LocaleProvider locale={locale}>
          <BuildForm key={locale} />
        </LocaleProvider>
      </AppConfigContext>
    </EditorStateProvider>
  </QueryClientProvider>
);

const queryClient = new QueryClient();

const renderBuildForm = (
  initialLocale: Locale,
  supportedLanguages = config.supportedLanguages
) => {
  const drafts = createDrafts();
  const { rerender } = render(
    buildFormTree(initialLocale, supportedLanguages, drafts)
  );

  return (locale: Locale) =>
    rerender(buildFormTree(locale, supportedLanguages, drafts));
};

const getLanguageSelect = () =>
  screen.getByRole("combobox", { name: /^(?:Language|言語)$/u }) as HTMLSelectElement;

const getEpubLanguage = () => getLanguageSelect().value;

describe("build form EPUB language", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    // oxlint-disable-next-line unicorn/no-document-cookie -- jsdom has no Cookie Store API.
    document.cookie = `${localeCookieName}=; Path=/; Max-Age=0`;
  });

  it("defaults to the interface language and follows a later switch", () => {
    const switchLocale = renderBuildForm("en");

    expect(getEpubLanguage()).toBe("en");
    expect(
      within(screen.getByRole("combobox", { name: "Language" })).getByRole(
        "option",
        { name: "Japanese" }
      )
    ).toBeTruthy();

    switchLocale("ja");

    expect(getEpubLanguage()).toBe("ja");
    expect(
      within(screen.getByRole("combobox", { name: "言語" })).getByRole(
        "option",
        { name: "日本語" }
      )
    ).toBeTruthy();
  });

  it("defaults to the first supported language when the interface language is not offered", () => {
    renderBuildForm("en", ["ja", "fr"]);

    expect(getEpubLanguage()).toBe("ja");
  });

  it("keeps a language the user picked when the interface language changes", () => {
    const switchLocale = renderBuildForm("en");

    fireEvent.change(getLanguageSelect(), {
      target: { value: "ja" },
    });
    switchLocale("ja");
    switchLocale("en");

    expect(getEpubLanguage()).toBe("ja");
  });

  it("keeps the title entered before a language switch", () => {
    const switchLocale = renderBuildForm("en");

    fireEvent.change(screen.getByRole("textbox", { name: /^Title/u }), {
      target: { value: "Draft" },
    });
    switchLocale("ja");

    expect(
      (screen.getByRole("textbox", { name: /^タイトル/u }) as HTMLInputElement)
        .value
    ).toBe("Draft");
  });
});
