// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  it("waits for confirmation and transfers selected storage images in spine order", async () => {
    const start = Promise.withResolvers<undefined>();
    const complete = Promise.withResolvers<undefined>();
    const url = "https://storage.example/book.zip";
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const archive = crypto.randomUUID();
    const downloads = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    class StorageRequest extends EventTarget {
      readonly upload = new EventTarget();
      open = vi.fn<() => void>();
      abort = vi.fn<() => void>();
      send() {
        start.resolve(undefined);
        void complete.promise.then(() =>
          this.dispatchEvent(new Event("loadend"))
        );
      }
    }
    vi.stubGlobal("XMLHttpRequest", StorageRequest);
    let project = "";
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((path, options) => {
        const input = JSON.parse(String(options?.body)) as {
          assets: string[];
          files: { id: string }[];
          project: string;
        };
        switch (path) {
          case "/api/v1/uploads": {
            ({ project } = input);
            return Promise.resolve(
              Response.json(input.files.map(({ id }) => ({ id, url })))
            );
          }
          case "/api/v1/uploads/confirm": {
            return Promise.resolve(Response.json(input.assets));
          }
          case "/api/extract": {
            return Promise.resolve(
              Response.json({
                archive,
                filename: "book.zip",
                images: ids.map((id, i) => ({
                  id,
                  mimeType: "image/png",
                  name: `page-${i + 1}.png`,
                  size: 42,
                })),
                project,
                readingDirection: "ltr",
                spreadStartIndex: 1,
                title: "Book",
                url,
              })
            );
          }
          case "/api/v1/uploads/download": {
            return Promise.resolve(
              Response.json({ filename: "selected-images.zip", url })
            );
          }
          default: {
            throw new Error(`Unexpected request to ${String(path)}`);
          }
        }
      });

    const drafts = createDrafts();
    const direct = limits.then((config) => ({
      ...config,
      directUploads: true,
    }));
    await act(async () => {
      render(extractFormTree("en", direct, drafts));
      await direct;
    });
    fireEvent.change(
      document.querySelector("input[type=file]") as HTMLInputElement,
      {
        target: {
          files: [
            new File(["epub"], "book.epub", { type: "application/epub+zip" }),
          ],
        },
      }
    );
    await screen.findByRole("progressbar", { name: "Upload progress" });
    await start.promise;
    fireEvent.click(screen.getByRole("button", { name: "Extract images" }));
    expect(network.mock.calls.map(([path]) => path)).toStrictEqual([
      "/api/v1/uploads",
    ]);
    await act(() => complete.resolve(undefined));
    const first = await screen.findByRole("checkbox", {
      name: "Select page-1.png",
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select page-2.png" })
    );
    fireEvent.click(first);
    fireEvent.click(screen.getByRole("button", { name: "Download selected" }));
    await waitFor(() => expect(downloads).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Add to Build" }));

    const source = (id: string) => ({
      id,
      project,
      url: expect.stringContaining(id),
    });
    expect(drafts.get("build.values")).toMatchObject({
      buildFiles: ids.map(source),
    });
    expect(network.mock.calls.map(([path]) => path)).toStrictEqual([
      "/api/v1/uploads",
      "/api/v1/uploads/confirm",
      "/api/extract",
      "/api/v1/uploads/download",
    ]);
    expect(JSON.parse(String(network.mock.lastCall?.[1]?.body))).toStrictEqual({
      assets: ids,
      project,
    });
  });
});
