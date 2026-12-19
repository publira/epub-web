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
import { captureDraft } from "#lib/editor-draft-values";
import { createDrafts } from "#lib/editor-drafts";
import { AppConfigContext } from "#lib/hooks";
import { UploadQueue } from "#lib/uploads";

import { DraftRecovery } from "../editor/draft-recovery";
import { EditorStateProvider } from "../editor/editor-state";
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

const getEpubPicker = () =>
  document.querySelector<HTMLInputElement>("input[type=file]");

describe("extract form", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("inspects the selected EPUB and translates its findings when switching languages", async () => {
    const drafts = createDrafts();
    const file = new File(["epub"], "book.epub", {
      type: "application/epub+zip",
    });
    const fetchReport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        findings: [{ code: "mixedViewports", severity: "warning" }],
        omittedFindings: 0,
        summary: {
          direction: "rtl",
          imageCount: 0,
          images: [],
          layout: "pre-paginated",
          omittedViewports: 0,
          spineCount: 2,
          spineImageCount: 0,
          title: "Sample title",
          viewports: [
            { height: 600, pages: 1, width: 400 },
            { height: 400, pages: 1, width: 600 },
          ],
        },
        version: "3.0",
      })
    );
    vi.stubGlobal("fetch", fetchReport);
    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(extractFormTree("en", limits, drafts));
      await limits;
    });
    fireEvent.change(getEpubPicker() as HTMLInputElement, {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Inspect EPUB" }));

    await expect(
      screen.findByRole("heading", { name: "EPUB inspection" })
    ).resolves.toBeTruthy();
    const warning = screen.getByText(
      /Fixed-layout entries use different viewport sizes/u
    );
    const selected = screen.getByText("Selected: book.epub");
    expect([warning, selected]).toStrictEqual([
      expect.any(HTMLElement),
      expect.any(HTMLElement),
    ]);
    await act(async () => {
      view?.rerender(extractFormTree("ja", limits, drafts));
      await limits;
    });
    await expect(
      screen.findByText(/固定レイアウト内で異なるサイズ/u)
    ).resolves.toBeTruthy();
    expect(fetchReport).toHaveBeenCalledExactlyOnceWith("/api/v1/inspect", {
      body: expect.any(FormData),
      method: "POST",
    });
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

  it("reenables extraction and inspection when the saved draft replaces an invalid EPUB", async () => {
    const checking = Promise.withResolvers<Response>();
    const drafts = createDrafts();
    const previous = createDrafts();
    const project = crypto.randomUUID();
    const extractFile = {
      id: crypto.randomUUID(),
      input: true as const,
      lastModified: 1,
      name: "saved.epub",
      project,
      size: 10,
      type: "application/epub+zip",
      url: "https://storage.example/saved.epub",
    };
    previous.set("extract.values", { extractFile });
    previous.set(
      "extract.uploads",
      UploadQueue.restore("extract", project, [extractFile], [])
    );
    const document = captureDraft(previous);
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(checking.promise)
        .mockResolvedValueOnce(
          Response.json({ available: document?.refs, discarded: [], document })
        )
    );
    const config = limits.then((value) => ({
      ...value,
      directUploads: true,
      maxUploadMB: 1,
    }));
    await act(() => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EditorStateProvider drafts={drafts}>
            <AppConfigContext value={config}>
              <TestIntlProvider>
                <DraftRecovery timeZone="UTC">
                  <ExtractForm />
                </DraftRecovery>
              </TestIntlProvider>
            </AppConfigContext>
          </EditorStateProvider>
        </QueryClientProvider>
      );
    });

    const inspect = screen.getByRole<HTMLButtonElement>("button", {
      name: "Inspect EPUB",
    });
    const extract = screen.getByRole<HTMLButtonElement>("button", {
      name: "Extract images",
    });
    const sizeError = "Each request can be up to 1 MiB.";
    await act(() => {
      fireEvent.change(getEpubPicker() as HTMLInputElement, {
        target: {
          files: [
            new File([new Uint8Array(1024 * 1024 + 1)], "oversized.epub", {
              type: "application/epub+zip",
            }),
          ],
        },
      });
    });
    expect(screen.getByText(sizeError)).toBeTruthy();
    expect({
      extract: extract.disabled,
      inspect: inspect.disabled,
    }).toStrictEqual({ extract: true, inspect: true });

    await act(() => {
      checking.resolve(
        Response.json({
          deleting: false,
          expires: new Date(Date.now() + 600_000).toISOString(),
          revision: crypto.randomUUID(),
          saved: true,
          scope: crypto.randomUUID(),
        })
      );
    });
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
    });

    expect(screen.getByText("Selected: saved.epub")).toBeTruthy();
    expect(screen.queryByText(sizeError)).toBeNull();
    expect({
      extract: extract.disabled,
      inspect: inspect.disabled,
    }).toStrictEqual({ extract: false, inspect: false });
  });

  it("blocks early drops and shows the localized disclosure when the picker becomes available", async () => {
    const pending = Promise.withResolvers<AppConfig>();
    const network = vi.spyOn(globalThis, "fetch");
    const drafts = createDrafts();
    const { rerender } = render(extractFormTree("en", pending.promise, drafts));

    expect(getEpubPicker()?.disabled).toBeTruthy();
    fireEvent.drop(screen.getByText("Selected: None"), {
      dataTransfer: {
        files: [
          new File(["epub"], "book.epub", { type: "application/epub+zip" }),
        ],
      },
    });
    expect(network).not.toHaveBeenCalled();
    const direct = limits.then((config) => ({
      ...config,
      directUploads: true,
    }));
    await act(async () => {
      rerender(extractFormTree("ja", direct, drafts));
      pending.resolve(await limits);
      await direct;
    });

    const notice = screen.getByText(/選択またはドロップすると/u);
    expect({
      describedBy: getEpubPicker()?.getAttribute("aria-describedby"),
      disabled: getEpubPicker()?.disabled,
    }).toStrictEqual({ describedBy: notice.id, disabled: false });
    expect(drafts.get("extract.values")).toStrictEqual({ extractFile: null });
    expect(network).not.toHaveBeenCalled();
  });

  it("announces upload failure in the mounted Japanese status", async () => {
    const direct = limits.then((config) => ({
      ...config,
      directUploads: true,
    }));
    const request = Promise.withResolvers<Response>();
    vi.spyOn(globalThis, "fetch").mockReturnValue(request.promise);
    await act(async () => {
      render(extractFormTree("ja", direct, createDrafts()));
      await direct;
    });
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.change(getEpubPicker() as HTMLInputElement, {
      target: {
        files: [
          new File(["epub"], "book.epub", { type: "application/epub+zip" }),
        ],
      },
    });
    await act(() =>
      request.resolve(
        Response.json({ code: "upload_unavailable" }, { status: 503 })
      )
    );
    expect(
      screen.getByText(
        "アップロード状況：1件中0件が完了し、1件が失敗しました。"
      )
    ).toBe(status);
  });

  it("waits for confirmation and transfers selected storage images in spine order", async () => {
    const start = Promise.withResolvers<undefined>();
    const complete = Promise.withResolvers<undefined>();
    const conversion = Promise.withResolvers<undefined>();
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
    let deletions = 0;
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
            return conversion.promise.then(() =>
              Response.json({
                archive,
                filename: "book.zip",
                images: ids.map((id, i) => ({
                  id,
                  cover: i === 0,
                  placement: i === 0 ? "center" : "left",
                  mimeType: "image/png",
                  name: `page-${i + 1}.png`,
                  size: 42,
                })),
                metadata: {
                  language: "ja",
                  layout: "pre-paginated",
                  title: "作品",
                },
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
          case "/api/v1/uploads/discard": {
            deletions += 1;
            return Promise.resolve(
              deletions === 1
                ? Response.json({ code: "upload_unavailable" }, { status: 503 })
                : new Response(null, { status: 204 })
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
    const status = screen.getByRole("status");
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
    await screen.findByRole("progressbar", {
      name: "Upload progress for book.epub",
    });
    await start.promise;
    fireEvent.click(screen.getByRole("button", { name: "Extract images" }));
    expect(network.mock.calls.map(([path]) => path)).toStrictEqual([
      "/api/v1/uploads",
    ]);
    await act(() => complete.resolve(undefined));
    await expect(screen.findByText("Uploads: 1 of 1 complete.")).resolves.toBe(
      status
    );
    await act(() => conversion.resolve(undefined));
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
    expect({
      draft: drafts.get("build.values"),
      metadataImport: drafts.get("build.import"),
      progress: screen.queryByRole("progressbar"),
      paths: network.mock.calls.map(([path]) => path),
      selection: JSON.parse(
        String(network.mock.lastCall?.[1]?.body)
      ) as unknown,
    }).toMatchObject({
      draft: {
        buildAssets: ids.map((id, index) => ({
          file: source(id),
          options: {
            placement: index === 0 ? "center" : "left",
            split: "keep",
          },
        })),
        title: "",
      },
      metadataImport: {
        coverAssetId: expect.any(String),
        direction: "ltr",
        metadata: { language: "ja", title: "作品" },
      },
      progress: null,
      paths: [
        "/api/v1/uploads",
        "/api/v1/uploads/confirm",
        "/api/extract",
        "/api/v1/uploads/download",
      ],
      selection: { assets: ids, project },
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Discard project and delete files" })
    );
    const retry = await screen.findByRole("button", { name: "Retry deletion" });
    expect({
      gallery: screen.queryByRole("checkbox", { name: "Select page-1.png" }),
      draft: drafts.get("build.values"),
      path: network.mock.lastCall?.[0],
    }).toMatchObject({
      gallery: null,
      draft: { buildAssets: [] },
      path: "/api/v1/uploads/discard",
    });
    await act(() => fireEvent.click(retry));
    expect({
      attempts: deletions,
      body: JSON.parse(String(network.mock.lastCall?.[1]?.body)) as unknown,
      retry: screen.queryByRole("button", { name: "Retry deletion" }),
    }).toStrictEqual({
      attempts: 2,
      body: { assets: [], project },
      retry: null,
    });
  });
});
