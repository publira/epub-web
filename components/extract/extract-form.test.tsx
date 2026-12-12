// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";

import { createDrafts, EditorStateProvider } from "../editor/editor-state";
import { LocaleProvider } from "../i18n/locale-provider";
import { ExtractForm } from "./extract-form";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

const limits = Promise.resolve<AppConfig>({
  maxAssetBytes: 0,
  maxImageLongEdge: 0,
  maxImagePixels: 0,
  maxPages: 0,
  maxUploadMB: 0,
  requestTimeoutMs: 0,
  supportedLanguages: ["ja", "en"],
});

describe("extract form", () => {
  afterEach(() => {
    cleanup();
  });

  it("applies a reset that waited while the page was away", async () => {
    // An extraction finished while the build page was shown.
    const drafts = createDrafts();
    drafts.set("extract.values", {
      extractFile: new File(["epub"], "book.epub", {
        type: "application/epub+zip",
      }),
    });
    drafts.set("extract.shouldResetForm", true);

    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EditorStateProvider drafts={drafts}>
            <AppConfigContext value={limits}>
              <LocaleProvider locale="en">
                <ExtractForm />
              </LocaleProvider>
            </AppConfigContext>
          </EditorStateProvider>
        </QueryClientProvider>
      );
      await limits;
    });

    expect(screen.getByText("Selected: None")).toBeTruthy();
    expect(drafts.get("extract.values")).toStrictEqual({ extractFile: null });
  });
});
