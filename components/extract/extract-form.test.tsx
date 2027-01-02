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
import { strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { createBuildAsset, createBuildBlank } from "#lib/build";
import { getEmptyBuildValues } from "#lib/build-draft";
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
  useSearchParams: () =>
    new URLSearchParams("lang=en&mode=extract") as ReturnType<
      typeof import("next/navigation").useSearchParams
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

const epub = (name: string) =>
  new File(["epub"], name, { type: "application/epub+zip" });

const selectEpub = (name: string) =>
  act(() => {
    fireEvent.change(getEpubPicker() as HTMLInputElement, {
      target: { files: [epub(name)] },
    });
  });

const clickButton = (name: string) =>
  act(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

const isDisabled = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name }).disabled;

const extractedZip = (count: number) =>
  new Response(
    zipSync({
      "epub-web.json": strToU8(
        JSON.stringify({
          images: Array.from({ length: count }, (_, index) => ({
            cover: index === 0,
            mimeType: "image/png",
            path: `images/page-${index + 1}.png`,
          })),
          metadata: { layout: "pre-paginated", title: "Source title" },
          readingDirection: "ltr",
          spreadStartIndex: 0,
        })
      ),
      ...Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `images/${index}`,
          strToU8("image"),
        ])
      ),
    }),
    { headers: { "X-EPUB-Extract-Metadata": "zip-v1" } }
  );

const warningReport = () =>
  Response.json({
    findings: [
      { code: "missingCover", severity: "warning" },
      { code: "webp", severity: "warning" },
      { code: "navigation", severity: "error" },
    ],
    omittedFindings: 0,
    version: "3.0",
  });

/** Shows the form without object storage, with the server's `responses`. */
const showExtractForm = async (
  responses: Record<string, () => Response>,
  drafts = createDrafts(),
  config = limits
) => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockImplementation((path) => Promise.resolve(responses[String(path)]()))
  );
  let created = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    created += 1;
    return `blob:${created}`;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  await act(async () => {
    render(extractFormTree("en", config, drafts));
    await config;
  });
  return drafts;
};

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
    ).resolves.toBeDefined();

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
    ).resolves.toBeDefined();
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

    expect(screen.getByText("Selected: None")).toBeDefined();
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

    expect(screen.getByText(sizeError)).toBeDefined();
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

    expect(screen.getByText("Selected: saved.epub")).toBeDefined();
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

    expect(getEpubPicker()?.disabled).toBe(true);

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
    fireEvent.click(
      screen.getByRole("button", { name: "Download selected images" })
    );
    await waitFor(() => expect(downloads).toHaveBeenCalledOnce());
    fireEvent.change(
      screen.getByRole("combobox", { name: "Download format" }),
      { target: { value: "cbz" } }
    );
    await clickButton("Download all images");
    await waitFor(() => expect(downloads).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(isDisabled("Download selected images")).toBe(false)
    );
    await clickButton("Download selected images");
    await waitFor(() => expect(downloads).toHaveBeenCalledTimes(3));
    await clickButton("Add selected images to Build");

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
      archives: network.mock.calls
        .slice(-3)
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown),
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
        "/api/v1/uploads/download",
        "/api/v1/uploads/download",
      ],
      archives: [
        { assets: ids, project },
        { assets: ids, format: "cbz", project, title: "book" },
        { assets: ids, format: "cbz", project },
      ],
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

  it("puts the images of an inspected EPUB before its collapsed report", async () => {
    await showExtractForm({
      "/api/extract": () => extractedZip(2),
      "/api/v1/inspect": warningReport,
    });
    await selectEpub("book.epub");
    await clickButton("Inspect EPUB");
    const report = await screen.findByRole("heading", {
      name: "EPUB inspection",
    });
    const details = report.closest("details");

    expect(details?.open).toBe(true);

    await clickButton("Extract images");
    const heading = await screen.findByRole("heading", {
      name: "Extracted images (2)",
    });

    expect({
      cta: screen.queryByText("Choose another EPUB file") !== null,
      focused: document.activeElement === heading,
      open: details?.open,
      sources: screen.getAllByText("Source: book.epub").length,
      submit: screen.queryByRole("button", { name: "Extract images" }),
      summary: details?.querySelector("summary")?.textContent,
    }).toStrictEqual({
      cta: true,
      focused: true,
      open: false,
      // The picker, the report and the gallery name the EPUB they belong to.
      sources: 3,
      submit: null,
      summary: "EPUB inspectionSource: book.epubErrors: 1Warnings: 2",
    });
    expect(screen.getByText("Extracted 2 images.")).toBeDefined();
  });

  it("replaces or clears the result of an EPUB extracted without an inspection", async () => {
    let count = 2;
    const drafts = await showExtractForm({
      "/api/extract": () => extractedZip(count),
    });
    await selectEpub("first.epub");
    await clickButton("Extract images");
    await screen.findByRole("heading", { name: "Extracted images (2)" });

    expect(
      screen.queryByRole("heading", { name: "EPUB inspection" })
    ).toBeNull();

    await selectEpub("second.epub");

    expect({
      result: drafts.get("extract.result"),
      selected: screen.queryByText("Selected: second.epub") !== null,
      source: screen.queryByText("Source: first.epub"),
    }).toStrictEqual({ result: null, selected: true, source: null });

    count = 1;
    await clickButton("Extract images");
    await screen.findByRole("heading", { name: "Extracted images (1)" });

    expect(screen.getAllByText("Source: second.epub")).toHaveLength(2);

    await clickButton("Clear results");

    expect({
      focused: document.activeElement === getEpubPicker(),
      result: drafts.get("extract.result"),
      selected: screen.queryByText("Selected: None") !== null,
    }).toStrictEqual({ focused: true, result: null, selected: true });
    expect(
      screen.getByRole("button", { name: "Extract images" })
    ).toBeDefined();
  });

  it("leaves the focus where the user moved it while extracting", async () => {
    const extraction = Promise.withResolvers<Response>();
    await showExtractForm({});
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockReturnValue(extraction.promise)
    );
    const outside = document.createElement("button");
    document.body.append(outside);
    await selectEpub("book.epub");
    await clickButton("Extract images");
    outside.focus();
    await act(() => extraction.resolve(extractedZip(1)));
    await screen.findByRole("heading", { name: "Extracted images (1)" });

    expect(document.activeElement).toBe(outside);

    outside.remove();
  });

  it("selects and clears every image and downloads all or the selection", async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function click(this: HTMLAnchorElement) {
        downloads.push(this.download);
      }
    );
    await showExtractForm({ "/api/extract": () => extractedZip(3) });
    await selectEpub("book.epub");
    await clickButton("Extract images");
    await screen.findByText("0 of 3 selected");

    expect({
      all: isDisabled("Download all images"),
      selected: isDisabled("Download selected images"),
      transfer: isDisabled("Add selected images to Build"),
    }).toStrictEqual({ all: false, selected: true, transfer: true });

    const selectAll = screen.getByRole("button", { name: "Select all" });
    selectAll.focus();
    await clickButton("Select all");

    expect({
      count: screen.queryByText("3 of 3 selected") !== null,
      disabled: selectAll.getAttribute("aria-disabled"),
      focused: document.activeElement === selectAll,
    }).toStrictEqual({ count: true, disabled: "true", focused: true });

    await act(() => {
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select page-2.png" })
      );
    });

    expect(screen.getByText("2 of 3 selected")).toBeDefined();

    await clickButton("Download selected images");
    await waitFor(() => expect(downloads).toHaveLength(1));
    await waitFor(() => expect(isDisabled("Download all images")).toBe(false));
    await clickButton("Download all images");
    await waitFor(() => expect(downloads).toHaveLength(2));
    await clickButton("Download page-3.png");

    expect(downloads).toStrictEqual([
      "selected-images.zip",
      "extracted.zip",
      "page-3.png",
    ]);

    await clickButton("Clear selection");

    expect(screen.getByText("0 of 3 selected")).toBeDefined();
  });

  it("downloads local images as numbered CBZ pages", async () => {
    const blobs = new Map<string, Blob>();
    const downloads: { name: string; url: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function click(this: HTMLAnchorElement) {
        downloads.push({ name: this.download, url: this.href });
      }
    );
    await showExtractForm({ "/api/extract": () => extractedZip(3) });
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const url = `blob:${blobs.size}`;
      blobs.set(url, blob as Blob);
      return url;
    });
    await selectEpub("book.epub");
    await clickButton("Extract images");
    await screen.findByText("0 of 3 selected");
    fireEvent.change(
      screen.getByRole("combobox", { name: "Download format" }),
      { target: { value: "cbz" } }
    );
    await clickButton("Download all images");
    await waitFor(() => expect(downloads).toHaveLength(1));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select page-3.png" })
    );
    await waitFor(() =>
      expect(isDisabled("Download selected images")).toBe(false)
    );
    await clickButton("Download selected images");
    await waitFor(() => expect(downloads).toHaveLength(2));

    const archives = await Promise.all(
      downloads.map(async ({ name, url }) => {
        const archive = blobs.get(url) as Blob;
        return {
          name,
          pages: Object.keys(unzipSync(await archive.bytes())),
          type: archive.type,
        };
      })
    );

    expect(archives).toStrictEqual([
      {
        name: "extracted.cbz",
        pages: ["001.png", "002.png", "003.png"],
        type: "application/vnd.comicbook+zip",
      },
      {
        name: "selected-images.cbz",
        pages: ["001.png"],
        type: "application/vnd.comicbook+zip",
      },
    ]);
  });

  it("adds images to a populated build draft and links to it", async () => {
    const drafts = createDrafts();
    const existing = createBuildAsset(
      new File(["image"], "existing.png", { type: "image/png" })
    );
    drafts.set("build.values", {
      ...getEmptyBuildValues(),
      buildAssets: [existing],
      title: "Draft title",
    });
    await showExtractForm({ "/api/extract": () => extractedZip(2) }, drafts);
    await selectEpub("book.epub");
    await clickButton("Extract images");
    await screen.findByText("0 of 2 selected");

    expect(screen.queryByRole("link", { name: "Open Build" })).toBeNull();

    await clickButton("Select all");
    await clickButton("Add selected images to Build");

    const link = screen.getByRole("link", { name: "Open Build" });

    expect({
      focused: document.activeElement === link,
      href: link.getAttribute("href"),
    }).toStrictEqual({ focused: true, href: "?lang=en" });
    expect(
      screen.getByText(
        "Added 2 images to Build. Open Build to review the source EPUB settings."
      )
    ).toBeDefined();
    // The metadata waits for the user's choice in Build.
    expect({
      metadata: drafts.get("build.import"),
      values: drafts.get("build.values"),
    }).toMatchObject({
      metadata: { metadata: { title: "Source title" } },
      values: {
        buildAssets: [
          existing,
          { file: { name: "page-1.png" } },
          { file: { name: "page-2.png" } },
        ],
        title: "Draft title",
      },
    });

    await clickButton("Clear selection");

    expect(screen.queryByRole("link", { name: "Open Build" })).toBeNull();
  });

  it("moves nothing when the selection would exceed a Build limit", async () => {
    const drafts = createDrafts();
    const values = {
      ...getEmptyBuildValues(),
      buildAssets: [
        createBuildAsset(
          new File(["image"], "existing.png", { type: "image/png" })
        ),
        createBuildBlank(),
      ],
    };
    drafts.set("build.values", values);
    await showExtractForm(
      { "/api/extract": () => extractedZip(2) },
      drafts,
      limits.then((config) => ({ ...config, maxPages: 3 }))
    );
    await selectEpub("book.epub");
    await clickButton("Extract images");
    await screen.findByText("0 of 2 selected");
    await clickButton("Select all");
    await clickButton("Add selected images to Build");

    expect(screen.getByText("A book can have up to 3 pages.")).toBeDefined();
    expect(drafts.get("build.values")).toBe(values);
    expect({
      imported: drafts.has("build.import"),
      link: screen.queryByRole("link", { name: "Open Build" }),
    }).toStrictEqual({ imported: false, link: null });

    await act(() => {
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Select page-2.png" })
      );
    });
    await clickButton("Add selected images to Build");

    expect(screen.queryByText("A book can have up to 3 pages.")).toBeNull();
    expect(drafts.get("build.values")).toMatchObject({
      buildAssets: [...values.buildAssets, { file: { name: "page-1.png" } }],
    });
  });

  it("checks a transfer against the Build pages as they are when the limits arrive", async () => {
    const drafts = createDrafts();
    const waiting = Promise.withResolvers<AppConfig>();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:page");
    drafts.set("extract.result", {
      images: [
        {
          blob: new Blob(["image"]),
          mimeType: "image/png",
          name: "page-1.png",
          url: "blob:page-1",
        },
      ],
      readingDirection: "ltr",
      spreadStartIndex: 0,
      title: "Source title",
      zipFilename: "extracted.zip",
    });
    await act(() => {
      render(extractFormTree("en", waiting.promise, drafts));
    });
    await clickButton("Select all");
    await clickButton("Add selected images to Build");
    const values = {
      ...getEmptyBuildValues(),
      buildAssets: [createBuildBlank()],
    };
    await act(async () => {
      drafts.set("build.values", values);
      waiting.resolve({ ...(await limits), maxPages: 1 });
      await waiting.promise;
    });

    expect(screen.getByText("A book can have up to 1 page.")).toBeDefined();
    expect(drafts.get("build.values")).toBe(values);
  });
});
