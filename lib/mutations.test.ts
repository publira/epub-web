import { it, vi, afterEach, expect, describe, beforeEach } from "vitest";

import { loadMessages } from "#locales/test-catalogs";

import { getAppConfig } from "./config";
import { createAppIntl } from "./i18n";
import {
  ApiError,
  buildMutationFn,
  extractMutationFn,
  getApiErrorMessage,
} from "./mutations";
import { zipAsync } from "./zip";

const en = createAppIntl("en", await loadMessages("en"));
const ja = createAppIntl("ja", await loadMessages("ja"));

describe("mutations", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const createObjectURL = vi.fn<() => string>(() => "blob:mock");

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
    });
    fetchMock.mockReset();
    createObjectURL.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("buildMutationFn returns blob and parsed filename", async () => {
    const blob = new Blob(["epub"]);
    fetchMock.mockResolvedValueOnce(
      new Response(blob, {
        headers: {
          "Content-Disposition": 'attachment; filename="book.epub"',
        },
        status: 200,
      })
    );

    const result = await buildMutationFn({
      authors: [],
      cover: false,
      direction: "rtl",
      files: [new File(["x"], "a.png", { type: "image/png" })],
      language: "ja",
      spread: "right",
      title: "book",
    });

    expect(result).toMatchObject({
      blob: { size: blob.size },
      filename: "book.epub",
    });
  }, 1000);

  it("buildMutationFn sends multiple authors", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob(["epub"]), { status: 200 })
    );

    await buildMutationFn({
      authors: ["Alice", "Bob"],
      cover: false,
      direction: "rtl",
      files: [new File(["x"], "a.png", { type: "image/png" })],
      language: "ja",
      spread: "right",
      title: "book",
    });

    const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;

    expect(requestInit?.body).toBeInstanceOf(FormData);

    const formData = requestInit?.body as FormData;

    expect(formData.getAll("authors")).toStrictEqual(["Alice", "Bob"]);
  }, 1000);

  it("buildMutationFn asks for a CBZ in either request and names it", async () => {
    const params = {
      authors: [],
      cover: false,
      direction: "rtl",
      files: [new File(["x"], "a.png", { type: "image/png" })],
      language: "ja",
      outputFormat: "cbz" as const,
      spread: "right",
      title: "comic",
    };
    fetchMock.mockResolvedValueOnce(new Response(new Blob(["cbz"])));

    await expect(buildMutationFn(params)).resolves.toMatchObject({
      filename: "comic.cbz",
    });

    const form = fetchMock.mock.lastCall?.[1]?.body as FormData;

    expect(form.get("output_format")).toBe("cbz");

    const stored = {
      filename: "comic.cbz",
      size: 3,
      url: "https://storage.example/comic.cbz",
    };
    fetchMock.mockResolvedValueOnce(Response.json(stored));

    await expect(
      buildMutationFn({
        ...params,
        uploads: { assets: ["asset"], project: "project" },
      })
    ).resolves.toStrictEqual(stored);
    expect(
      JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))
    ).toStrictEqual({
      assets: ["asset"],
      authors: [],
      cover: false,
      direction: "rtl",
      language: "ja",
      output_format: "cbz",
      project: "project",
      spread: "right",
      title: "comic",
    });
  }, 1000);

  it("extractMutationFn extracts image files only", async () => {
    const zipped = await zipAsync({
      "images/1.jpg": new Uint8Array([1, 2, 3]),
      "notes/readme.txt": new Uint8Array([5, 6, 7]),
    });
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob([new Uint8Array(zipped)]), {
        headers: {
          "Content-Disposition": 'attachment; filename="extracted.zip"',
          "X-EPUB-Reading-Direction": "ltr",
          "X-EPUB-Spread-Start": "1",
          "X-EPUB-Title": "Test%20work",
        },
        status: 200,
      })
    );

    const result = await extractMutationFn({
      file: new File(["dummy"], "test.epub", { type: "application/epub+zip" }),
    });

    expect(result).toMatchObject({
      images: [
        expect.objectContaining({ mimeType: "image/jpeg", name: "1.jpg" }),
      ],
      readingDirection: "ltr",
      spreadStartIndex: 1,
      title: "Test work",
      zipBlob: expect.any(Blob),
      zipFilename: "extracted.zip",
    });
    expect(createObjectURL).toHaveBeenCalledOnce();
  }, 1000);

  it("reads metadata and repeated page references from the multipart ZIP", async () => {
    const metadata = {
      creators: [{ name: "作家" }, { name: "Renée" }],
      language: "ja",
      layout: "pre-paginated",
      title: "作品",
    };
    const zipped = await zipAsync({
      "epub-web.json": new TextEncoder().encode(
        JSON.stringify({
          images: [
            {
              cover: true,
              mimeType: "image/png",
              path: "item/page",
              placement: "center",
            },
            { mimeType: "image/png", path: "item/page", placement: "left" },
          ],
          metadata,
          readingDirection: "ltr",
          spreadStartIndex: 1,
        })
      ),
      "images/0": new Uint8Array([1, 2]),
      "images/1": new Uint8Array([1, 2]),
    });
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array(zipped), {
        headers: { "X-EPUB-Extract-Metadata": "zip-v1" },
      })
    );
    const result = await extractMutationFn({
      file: new File(["epub"], "test.epub"),
    });
    const request = fetchMock.mock.lastCall?.[1]?.body;

    expect(request instanceof FormData && request.get("include_metadata")).toBe(
      "1"
    );
    expect(result).toMatchObject({
      images: [
        {
          blob: expect.any(Blob),
          name: "page",
          page: { cover: true, placement: "center" },
        },
        { blob: expect.any(Blob), name: "page", page: { placement: "left" } },
      ],
      metadata,
      readingDirection: "ltr",
      spreadStartIndex: 1,
      title: "作品",
    });
  });

  it("extractMutationFn preserves extensionless images using the EPUB MIME metadata", async () => {
    const zipped = await zipAsync({
      "images/1": new Uint8Array([1, 2, 3]),
    });
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob([new Uint8Array(zipped)]), {
        headers: {
          "X-EPUB-Image-MIME-Types": encodeURIComponent(
            JSON.stringify({ "images/1": "image/png" })
          ),
        },
        status: 200,
      })
    );

    const result = await extractMutationFn({
      file: new File(["dummy"], "test.epub", { type: "application/epub+zip" }),
    });

    expect(result.images).toStrictEqual([
      expect.objectContaining({ mimeType: "image/png", name: "1" }),
    ]);
    expect(createObjectURL).toHaveBeenCalledOnce();
  }, 1000);

  it("buildMutationFn throws ApiError from JSON response", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          code: "page_limit_exceeded",
          message: "Page limit exceeded.",
        },
        {
          status: 400,
        }
      )
    );

    await expect(
      buildMutationFn({
        authors: [],
        cover: false,
        direction: "rtl",
        files: [new File(["x"], "a.png", { type: "image/png" })],
        language: "ja",
        spread: "right",
        title: "book",
      })
    ).rejects.toMatchObject({
      code: "page_limit_exceeded",
      message: "Page limit exceeded.",
      name: "ApiError",
    });
  }, 1000);

  const config = getAppConfig({});

  it("getApiErrorMessage maps code to localized message", () => {
    const message = getApiErrorMessage(
      new ApiError("request_too_large", "Request too large."),
      "error.extractFailed",
      { ...config, maxUploadMB: 8 }
    );

    expect(message(en)).toBe("Each request can be up to 8 MiB.");
    expect(message(ja)).toBe("1リクエストあたり最大 8 MiB です。");
  }, 1000);

  it.each([
    [
      "upload_project_limit",
      /project limit.*Discard/u,
      /プロジェクト数.*破棄/u,
    ],
    [
      "upload_request_limit",
      /request limit.*reload/u,
      /リクエスト回数.*再読み込み/u,
    ],
    [
      "invalid_language",
      /not supported.*Choose another language/u,
      /対応していません.*別の言語を選択/u,
    ],
    ["conversion_busy", /busy.*try again/u, /変換を処理中.*お試しください/u],
  ])("gives recovery instructions for %s", (code, english, japanese) => {
    const message = getApiErrorMessage(
      new ApiError(code, "Limit reached."),
      "error.buildFailed"
    );

    expect(message(en)).toMatch(english);
    expect(message(ja)).toMatch(japanese);
  });

  it("getApiErrorMessage maps build option validation codes", () => {
    expect(
      getApiErrorMessage(
        new ApiError("invalid_layout", "Invalid layout."),
        "error.buildFailed"
      )(en)
    ).toBe("The layout setting is invalid.");

    expect(
      getApiErrorMessage(
        new ApiError("invalid_spread", "Invalid spread."),
        "error.buildFailed"
      )(en)
    ).toBe("The spread setting is invalid.");

    expect(
      getApiErrorMessage(
        new ApiError(
          "image_long_edge_limit_exceeded",
          "Image long edge limit exceeded."
        ),
        "error.buildFailed",
        { ...config, maxImageLongEdge: 2048 }
      )(en)
    ).toBe("The long edge of an image can be up to 2,048 px.");
  }, 1000);

  it("getApiErrorMessage pluralizes the timeout seconds", () => {
    const error = new ApiError("request_timeout", "Request timed out.");

    expect(
      getApiErrorMessage(error, "error.buildFailed", {
        ...config,
        requestTimeoutMs: 1000,
      })(en)
    ).toBe(
      "Processing timed out after 1 second. Please wait a moment and try again."
    );
    expect(
      getApiErrorMessage(error, "error.buildFailed", {
        ...config,
        requestTimeoutMs: 2500,
      })(en)
    ).toBe(
      "Processing timed out after 2.5 seconds. Please wait a moment and try again."
    );
  }, 1000);

  it("getApiErrorMessage preserves server message for unknown api codes", () => {
    const message = getApiErrorMessage(
      new ApiError("unexpected_code", "Server supplied message."),
      "error.buildFailed"
    );

    expect(message(en)).toBe("Server supplied message.");
  }, 1000);

  it("getApiErrorMessage localizes client-side extraction failures", () => {
    const message = getApiErrorMessage(
      new ApiError("no_images_found", "No image files were found."),
      "error.extractFailed"
    );

    expect(message(ja)).toBe("画像ファイルが見つかりません。");
  }, 1000);

  it("buildMutationFn converts network failures to ApiError", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(
      buildMutationFn({
        authors: [],
        cover: false,
        direction: "rtl",
        files: [new File(["x"], "a.png", { type: "image/png" })],
        language: "ja",
        spread: "right",
        title: "book",
      })
    ).rejects.toMatchObject({
      code: "network_error",
      name: "ApiError",
    });
  }, 1000);
});
