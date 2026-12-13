// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";

import { createDrafts, EditorStateProvider } from "../editor/editor-state";
import { ExtractForm } from "./extract-form";

vi.mock(import("next/navigation"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRouter: () =>
    ({ refresh: vi.fn<() => void>() }) as unknown as ReturnType<
      typeof import("next/navigation").useRouter
    >,
}));

const limits = Promise.resolve<AppConfig>({
  directUploads: false,
  maxAssetBytes: 0,
  maxImageLongEdge: 0,
  maxImagePixels: 0,
  maxPages: 0,
  maxUploadMB: 0,
  requestTimeoutMs: 0,
  supportedLanguages: ["ja", "en"],
});

const extractFormTree = (
  locale: "en" | "ja",
  config: Promise<AppConfig>,
  drafts: ReturnType<typeof createDrafts>
) => (
  <QueryClientProvider client={new QueryClient()}>
    <EditorStateProvider drafts={drafts}>
      <AppConfigContext value={config}>
        <TestIntlProvider locale={locale}>
          <ExtractForm key={locale} />
        </TestIntlProvider>
      </AppConfigContext>
    </EditorStateProvider>
  </QueryClientProvider>
);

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
              <TestIntlProvider locale="en">
                <ExtractForm />
              </TestIntlProvider>
            </AppConfigContext>
          </EditorStateProvider>
        </QueryClientProvider>
      );
      await limits;
    });

    expect(screen.getByText("Selected: None")).toBeTruthy();
    expect(drafts.get("extract.values")).toStrictEqual({ extractFile: null });
  });

  it("keeps an EPUB dropped before the limits arrive across a language switch", async () => {
    // Each language's page reads the limits anew, and the first page's may
    // arrive after the switch.
    const pending = Promise.withResolvers<AppConfig>();
    const drafts = createDrafts();
    const { rerender } = render(extractFormTree("en", pending.promise, drafts));

    fireEvent.drop(screen.getByText("Selected: None"), {
      dataTransfer: {
        files: [
          new File(["epub"], "book.epub", { type: "application/epub+zip" }),
        ],
      },
    });
    await act(async () => {
      rerender(extractFormTree("ja", limits, drafts));
      await limits;
    });
    await act(async () => {
      pending.resolve(await limits);
      await pending.promise;
    });

    expect(screen.getByText(/book\.epub/u)).toBeTruthy();
  });

  it("keeps an EPUB picked while an earlier drop waits for the limits", async () => {
    const pending = Promise.withResolvers<AppConfig>();
    const drafts = createDrafts();
    // Lets the effects run while the limits are still on the way.
    await act(() => {
      render(extractFormTree("en", pending.promise, drafts));
    });

    fireEvent.drop(screen.getByText("Selected: None"), {
      dataTransfer: {
        files: [new File(["a"], "a.epub", { type: "application/epub+zip" })],
      },
    });
    fireEvent.change(
      document.querySelector("input[type=file]") as HTMLInputElement,
      {
        target: {
          files: [new File(["b"], "b.epub", { type: "application/epub+zip" })],
        },
      }
    );
    await act(async () => {
      pending.resolve(await limits);
      await pending.promise;
    });

    expect(screen.getByText("Selected: b.epub")).toBeTruthy();
  });
});
