import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { isBuildAsset } from "#lib/build";
import type { BuildEntry, BuildImageOptions } from "#lib/build";
import {
  getChapterEntries,
  getChapterRows,
  importChapterMarkers,
} from "#lib/build-chapters";
import type { ChapterEntry } from "#lib/build-chapters";
import { getEmptyBuildValues } from "#lib/build-draft";
import { getBuildPayload } from "#lib/build-payload";
import {
  getAutomaticViewport,
  getBuildPagePreviews,
  getBuildPageRanges,
} from "#lib/build-viewport";
import { buildMutationFn } from "#lib/mutations";

import { gif, png, readJSONError, sameOrigin } from "./fixtures";
import { startServer } from "./server";
import type { RunningServer } from "./server";

const buildForm = (count: number) => {
  const form = new FormData();
  form.set("title", "テスト本");
  form.set("language", "ja");
  for (let index = 0; index < count; index += 1) {
    form.append(
      "images",
      new Blob([png(60, 80)], { type: "image/png" }),
      `page-${index}.png`
    );
  }
  return form;
};

const post = (server: RunningServer, endpoint: string, body: FormData) =>
  fetch(`${server.url}${endpoint}`, {
    body,
    headers: sameOrigin,
    method: "POST",
  });

const jsonError = (status: number, code: string) => ({
  body: expect.objectContaining({ code, message: expect.any(String) }),
  contentType: "application/json",
  status,
});

const isMultipartTempFile = (name: string) => name.startsWith("multipart-");

// Waits until `ready` holds, for at most five seconds.
const waitFor = async (ready: () => boolean, what: string) => {
  const deadline = Date.now() + 5000;
  while (!ready()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await delay(20);
  }
};

const attribute = (tag: string, name: string) =>
  new RegExp(` ${name}="(?<value>[^"]*)"`, "u").exec(tag)?.groups?.value;

describe("the API", () => {
  let server: RunningServer;
  let tempDir: string;
  const hasTempFiles = () => readdirSync(tempDir).some(isMultipartTempFile);

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "epub-web-integration-"));
    // TMPDIR is where Go spills multipart uploads.
    server = await startServer({
      EPUB_WEB_SUPPORTED_LANGUAGES: "ja,en,zh-Hant",
      TMPDIR: tempDir,
    });
  });

  afterAll(async () => {
    await server.stop();
    rmSync(tempDir, { force: true, recursive: true });
  });

  it("builds an EPUB", async () => {
    const response = await post(server, "/api/build", buildForm(3));

    expect(response.status).toBe(200);
    expect(response.headers.get("X-EPUB-Build-Profile")).toBeNull();
    expect({
      "content-disposition": response.headers.get("content-disposition"),
      "content-type": response.headers.get("content-type"),
      "x-content-type-options": response.headers.get("x-content-type-options"),
    }).toStrictEqual({
      "content-disposition":
        "attachment; filename=\"____.epub\"; filename*=UTF-8''%E3%83%86%E3%82%B9%E3%83%88%E6%9C%AC.epub",
      "content-type": "application/epub+zip",
      "x-content-type-options": "nosniff",
    });
  });

  it("builds a CBZ of the page images in order", async () => {
    const page = png(60, 80);
    const last = gif();
    const form = buildForm(0);
    form.set("output_format", "cbz");
    form.set("layout", "pre-paginated");
    form.set("image_options", JSON.stringify([{}, { rotation: 90 }, {}]));
    for (const [name, data] of Object.entries({
      "z.jpg": page,
      "spread.png": png(50, 30),
      "a.gif": last,
    })) {
      form.append("images", new Blob([data]), name);
    }
    const response = await post(server, "/api/build", form);
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const rotated = new DataView(archive["002.png"].buffer);

    expect({
      disposition: response.headers.get("content-disposition"),
      height: rotated.getUint32(20),
      images: [archive["001.png"], archive["003.gif"]],
      names: Object.keys(archive),
      status: response.status,
      type: response.headers.get("content-type"),
      width: rotated.getUint32(16),
    }).toStrictEqual({
      disposition: expect.stringContaining(".cbz"),
      height: 50,
      images: [page, last],
      names: ["001.png", "002.png", "003.gif"],
      status: 200,
      type: "application/vnd.comicbook+zip",
      width: 30,
    });

    form.set("output_format", "cbr");

    await expect(
      readJSONError(await post(server, "/api/build", form))
    ).resolves.toMatchObject(jsonError(400, "invalid_output_format"));
  });

  it("reports publication profile errors alongside the unchanged EPUB", async () => {
    const image = gif();
    const form = buildForm(0);
    form.set("profile", "ebpaj");
    form.set("images", new Blob([image], { type: "image/gif" }), "page.gif");
    const response = await post(server, "/api/build", form);
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));

    expect({
      image: archive["item/image/p-001.gif"],
      report: JSON.parse(
        response.headers.get("X-EPUB-Build-Profile") ?? "null"
      ) as unknown,
      status: response.status,
    }).toStrictEqual({
      image,
      report: {
        findings: [
          {
            code: "imageName",
            count: 1,
            path: "item/image/p-001.gif",
            severity: "error",
          },
        ],
        profile: "ebpaj",
      },
      status: 200,
    });

    form.set("profile", "unknown");

    await expect(
      readJSONError(await post(server, "/api/build", form))
    ).resolves.toMatchObject(jsonError(400, "invalid_profile"));
  });

  it("extracts the images of an EPUB with its reading metadata", async () => {
    const built = await post(server, "/api/build", buildForm(3));
    const form = new FormData();
    form.set("epub", await built.blob(), "テスト本.epub");

    const response = await post(server, "/api/extract", form);

    expect(response.status).toBe(200);
    expect({
      "content-disposition": response.headers.get("content-disposition"),
      "content-type": response.headers.get("content-type"),
      "x-epub-image-mime-types": JSON.parse(
        decodeURIComponent(
          response.headers.get("x-epub-image-mime-types") ?? "{}"
        )
      ),
      "x-epub-reading-direction": response.headers.get(
        "x-epub-reading-direction"
      ),
      "x-epub-spread-start": response.headers.get("x-epub-spread-start"),
      "x-epub-title": decodeURIComponent(
        response.headers.get("x-epub-title") ?? ""
      ),
    }).toStrictEqual({
      "content-disposition":
        "attachment; filename=\"____.zip\"; filename*=UTF-8''%E3%83%86%E3%82%B9%E3%83%88%E6%9C%AC.zip",
      "content-type": "application/zip",
      "x-epub-image-mime-types": {
        "item/image/p-001.png": "image/png",
        "item/image/p-002.png": "image/png",
        "item/image/p-003.png": "image/png",
      },
      "x-epub-reading-direction": "rtl",
      "x-epub-spread-start": "1",
      "x-epub-title": "テスト本",
    });

    const archive = new Uint8Array(await response.arrayBuffer());

    expect(Object.keys(unzipSync(archive))).toHaveLength(3);
  });

  it("inspects an EPUB from a multipart upload", async () => {
    const build = buildForm(2);
    build.set("cover", "true");
    const built = await post(server, "/api/build", build);

    expect(built.status).toBe(200);

    const form = new FormData();
    form.set("epub", await built.blob(), "private.epub");

    const response = await post(server, "/api/v1/inspect", form);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      findings: [],
      summary: {
        cover: expect.stringMatching(/\.png$/u),
        direction: "rtl",
        imageCount: 2,
        images: [
          { dimensions: { height: 80, width: 60 }, format: "png" },
          { dimensions: { height: 80, width: 60 }, format: "png" },
        ],
        layout: "pre-paginated",
        spineCount: 2,
        title: "テスト本",
        viewports: [{ height: 80, pages: 2, width: 60 }],
      },
      version: "3.0",
    });
  });

  it("round-trips multilingual metadata and the selected pages in a rebuild", async () => {
    const metadata = {
      contributors: ["翻訳者"],
      creators: [{ fileAs: "さとう", name: "佐藤" }, { name: "Béatrice" }],
      descriptions: ["第一行\n第二行", "Résumé"],
      identifier: "urn:isbn:9780000000000",
      publicationDate: "2026-12",
      publishers: ["出版社", "Éditions"],
      renditionOrientation: "portrait",
      renditionSpread: "both",
      rights: ["© 2026"],
      subjects: ["漫画"],
      titleFileAs: "てすとぼん",
    };
    const build = buildForm(3);
    build.set("language", "zh-Hant");
    build.set("direction", "ltr");
    build.set("cover", "true");
    build.set("cover_index", "1");
    build.set(
      "image_options",
      JSON.stringify([{ placement: "right" }, {}, { placement: "left" }])
    );
    build.set("metadata", JSON.stringify(metadata));
    build.set(
      "chapters",
      JSON.stringify([
        { imageIndex: 0, title: "第一章" },
        { depth: 1, imageIndex: 1, title: "Interlude" },
        { depth: 1, imageIndex: 2, title: "الختام" },
      ])
    );

    const extract = async (source: FormData) => {
      const built = await post(server, "/api/build", source);

      expect(built.status).toBe(200);

      const input = new FormData();
      input.set("epub", await built.blob(), "book.epub");
      input.set("include_metadata", "1");
      const response = await post(server, "/api/extract", input);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("X-EPUB-Extract-Metadata")).toBe("zip-v1");
      expect(response.headers.get("X-EPUB-Title")).toBeNull();

      const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
      const manifest = JSON.parse(
        new TextDecoder().decode(files["epub-web.json"])
      ) as {
        chapters: ChapterEntry[];
        images: { cover?: boolean; mimeType: string; placement: string }[];
        metadata: typeof metadata & { language: string; title: string };
        readingDirection: string;
      };
      return { files, manifest };
    };

    const { files, manifest } = await extract(build);

    expect(manifest).toMatchObject({
      chapters: [
        { imageIndex: 0, title: "第一章" },
        { depth: 1, imageIndex: 1, title: "Interlude" },
        { depth: 1, imageIndex: 2, title: "الختام" },
      ],
      images: [
        { placement: "right" },
        { cover: true, placement: "center" },
        { placement: "left" },
      ],
      metadata: {
        ...metadata,
        language: "zh-Hant",
        layout: "pre-paginated",
        title: "テスト本",
      },
      readingDirection: "ltr",
    });

    const { language, title, ...reused } = manifest.metadata;
    const rebuilt = buildForm(0);
    rebuilt.set("title", title);
    rebuilt.set("language", language);
    rebuilt.set("direction", manifest.readingDirection);
    rebuilt.set(
      "metadata",
      JSON.stringify(
        Object.fromEntries(
          Object.entries(reused).filter(([key]) => key !== "layout")
        )
      )
    );
    const selected = [2, 0];
    const assets = selected.map((index) => ({ id: String(index) }));
    const markers = importChapterMarkers(
      manifest.chapters,
      new Map(selected.map((index) => [index, String(index)])),
      "source"
    );
    rebuilt.set(
      "chapters",
      JSON.stringify(getChapterEntries(getChapterRows(markers, assets)))
    );
    rebuilt.set(
      "image_options",
      JSON.stringify(
        selected.map((index) => ({
          placement: manifest.images[index].placement,
          split: "keep",
        }))
      )
    );
    for (const index of selected) {
      const image = manifest.images[index];
      rebuilt.append(
        "images",
        new Blob([new Uint8Array(files[`images/${index}`])], {
          type: image.mimeType,
        }),
        `page-${index}.png`
      );
    }
    const result = await extract(rebuilt);

    expect(result.manifest.chapters).toStrictEqual([
      { imageIndex: 0, title: "الختام" },
      { imageIndex: 1, title: "第一章" },
    ]);
    expect(result.manifest.metadata).toStrictEqual(manifest.metadata);
    expect(
      result.manifest.images.map(({ cover, placement }) => [cover, placement])
    ).toStrictEqual([
      [undefined, "left"],
      [undefined, "right"],
    ]);
  });

  it("rejects chapter links outside the submitted image order", async () => {
    const form = buildForm(2);
    form.set(
      "chapters",
      JSON.stringify([{ imageIndex: 2, title: "Missing image" }])
    );

    await expect(
      readJSONError(await post(server, "/api/build", form))
    ).resolves.toStrictEqual(jsonError(400, "invalid_chapters"));
  });

  it("rejects a publication language outside the configured ones", async () => {
    const form = buildForm(1);
    form.set("language", "fr");

    await expect(
      readJSONError(await post(server, "/api/build", form))
    ).resolves.toStrictEqual(jsonError(400, "invalid_language"));
  });

  it("validates optional publication metadata and generates a new identifier when omitted", async () => {
    const build = buildForm(1);
    build.set(
      "metadata",
      JSON.stringify({ descriptions: ["長".repeat(4096)] })
    );

    await expect(
      readJSONError(await post(server, "/api/build", build))
    ).resolves.toStrictEqual(jsonError(400, "invalid_metadata"));

    build.set("metadata", "{}");
    const readIdentifier = async () => {
      const res = await post(server, "/api/build", build);

      expect(res.status).toBe(200);

      const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
      const opf = new TextDecoder().decode(files["item/standard.opf"]);

      expect(opf).not.toContain("dc:description");

      return opf.match(
        /<dc:identifier[^>]*>(?<id>urn:uuid:[^<]+)<\/dc:identifier>/u
      )?.groups?.id;
    };
    const [first, second] = await Promise.all([
      readIdentifier(),
      readIdentifier(),
    ]);

    expect(first).toStrictEqual(expect.any(String));
    expect(second).toStrictEqual(expect.any(String));
    expect(first).not.toBe(second);
  });

  it("uses one fixed-layout viewport and extracts unchanged unsplit images", async () => {
    const cover = png(120, 60);
    const body = png(60, 80);
    const outlier = png(70, 70);
    const images = [cover, outlier, body, body];
    const build = buildForm(0);
    build.set("cover", "true");
    for (const image of images) {
      build.append(
        "images",
        new Blob([image], { type: "image/png" }),
        "page.png"
      );
    }

    const built = await post(server, "/api/build", build);

    expect(built.status).toBe(200);

    const epub = await built.blob();
    const files = unzipSync(new Uint8Array(await epub.arrayBuffer()));
    const pages = Object.entries(files)
      .filter(([name]) => name.startsWith("item/xhtml/"))
      .map(([, bytes]) => new TextDecoder().decode(bytes));

    expect(pages).toHaveLength(4);

    for (const page of pages) {
      expect(page).toContain('content="width=60, height=80"');
      expect(page.match(/preserveAspectRatio="xMidYMid meet"/gu)).toHaveLength(
        2
      );
    }

    const extract = new FormData();
    extract.set("epub", epub, "viewport.epub");
    const extracted = await post(server, "/api/extract", extract);

    expect(extracted.status).toBe(200);
    expect(
      Object.values(unzipSync(new Uint8Array(await extracted.arrayBuffer())))
    ).toStrictEqual(images);
  });

  it.each(["ltr", "rtl"] as const)(
    "matches the %s preview for mixed landscape pages and a cover",
    async (direction) => {
      const dimensions = [
        { width: 130, height: 60 },
        { width: 101, height: 70 },
        { width: 121, height: 80 },
        { width: 60, height: 80 },
        { width: 60, height: 80 },
      ];
      const options: BuildImageOptions[] = [
        { split: "split", placement: "left" },
        { split: "keep", placement: "center" },
        { split: "split" },
        { placement: "auto" },
        { placement: "left" },
      ];
      const build = buildForm(0);
      build.set("direction", direction);
      build.set("cover", "true");
      build.set("split_policy", "keep");
      build.set("image_options", JSON.stringify(options));
      for (const [index, { width, height }] of dimensions.entries()) {
        build.append(
          "images",
          new Blob([png(width, height)]),
          `page-${index}.png`
        );
      }
      const blank = {
        before_image: 2,
        placement: "auto" as const,
        background: "#334455",
      };
      build.set("blank_pages", JSON.stringify([blank]));
      options[1].rotation = 90;
      build.set("image_options", JSON.stringify(options));
      const preview = getBuildPagePreviews(
        dimensions
          .map((size, index) => ({
            blank: false,
            dimensions: size as (typeof dimensions)[number] | null,
            options: options[index],
          }))
          .toSpliced(blank.before_image, 0, {
            blank: true,
            dimensions: null,
            options: blank,
          }),
        { cover: true, direction, spread: "right", splitPolicy: "keep" }
      );
      if (!preview.every((image) => image !== null)) {
        throw new Error("Expected every preview image to have pages.");
      }
      const pages = preview.flat();
      const viewport = getAutomaticViewport(preview, true);
      const built = await post(server, "/api/build", build);

      expect(built.status).toBe(200);

      const bytes = await built.blob();
      const entries = unzipSync(new Uint8Array(await bytes.arrayBuffer()));
      const decoder = new TextDecoder();
      const opf = Object.entries(entries).find(([name]) =>
        name.endsWith(".opf")
      );
      const placements = [
        ...decoder
          .decode(opf?.[1])
          .matchAll(
            /properties="(?:rendition:)?page-spread-(?<side>left|right|center)"/gu
          ),
      ].map(({ groups }) => groups?.side);
      const expectedPlacements =
        direction === "rtl"
          ? ["center", "center", "center", "right", "left", "right", "left"]
          : ["center", "center", "right", "left", "right", "left", "left"];

      expect({
        epub: placements,
        preview: pages.map(({ placement }) => placement),
      }).toStrictEqual({
        epub: expectedPlacements,
        preview: expectedPlacements,
      });

      const xhtml = Object.entries(entries).filter(([name]) =>
        name.startsWith("item/xhtml/")
      );

      expect(xhtml).toHaveLength(pages.length);

      for (const [, data] of xhtml) {
        expect(decoder.decode(data)).toContain(
          `content="width=${viewport?.width}, height=${viewport?.height}"`
        );
      }
      const extract = new FormData();
      extract.set("epub", bytes, "mixed.epub");
      const extracted = await post(server, "/api/extract", extract);

      expect(extracted.status).toBe(200);

      const imageSizes = Object.values(
        unzipSync(new Uint8Array(await extracted.arrayBuffer()))
      ).map((image) => {
        const header = new DataView(image.buffer, image.byteOffset);
        return [header.getUint32(16), header.getUint32(20)];
      });

      expect(imageSizes).toStrictEqual(
        pages.map((page) => {
          const { width, height } = page.blank && viewport ? viewport : page;
          return [width, height];
        })
      );
    }
  );

  it.each(["ltr", "rtl"] as const)(
    "opens %s chapters at the EPUB pages the editor shows",
    async (direction) => {
      const sizes = {
        "1": { height: 80, width: 60 },
        "2": { height: 60, width: 120 },
        "3": { height: 80, width: 60 },
        "4": { height: 60, width: 120 },
        "5": { height: 80, width: 60 },
        "6": { height: 80, width: 60 },
        "7": { height: 80, width: 60 },
        "8": { height: 80, width: 60 },
      };
      const options: Record<string, BuildImageOptions> = {
        "4": { split: "keep" },
        "7": { rotation: 90 },
      };
      // Reordered, with a blank after the first split image.
      const buildAssets: BuildEntry[] = [
        "3",
        "2",
        "blank",
        "1",
        "4",
        "8",
        "6",
        "7",
        "5",
      ].map((id) =>
        id === "blank"
          ? { id, options: {} }
          : {
              file: new File(
                [png(sizes[id as "1"].width, sizes[id as "1"].height)],
                `${id}.png`,
                { type: "image/png" }
              ),
              id,
              options: options[id] ?? {},
            }
      );
      const assets = buildAssets.filter(isBuildAsset);
      const chapters = ["5", "6", "2", "1"].map((assetId) => ({
        assetId,
        id: `chapter-${assetId}`,
        title: `Image ${assetId}`,
      }));
      const values = {
        ...getEmptyBuildValues(),
        buildAssets,
        chapters,
        direction,
      };
      const rows = getChapterRows(chapters, assets);
      const ranges = getBuildPageRanges(
        getBuildPagePreviews(
          buildAssets.map((entry) => ({
            blank: !isBuildAsset(entry),
            dimensions: isBuildAsset(entry) ? sizes[entry.id as "1"] : null,
            options: entry.options,
          })),
          { ...values, coverIndex: 0 }
        )
      );
      const shown = rows.map(({ assetId, title }) => [
        title,
        ranges[buildAssets.findIndex(({ id }) => id === assetId)]?.first,
      ]);

      expect(shown).toStrictEqual([
        ["Image 2", 2],
        ["Image 1", 5],
        ["Image 6", 8],
        ["Image 5", 11],
      ]);

      const requests = vi
        .spyOn(globalThis, "fetch")
        .mockImplementationOnce((endpoint, init) =>
          post(server, String(endpoint), init?.body as FormData)
        );
      const result = await buildMutationFn(
        getBuildPayload(values, {
          chapters: getChapterEntries(rows),
          locale: "en",
          quality: { preset: "original" },
          supportedLanguages: ["en"],
          viewport: { mode: "auto" },
        })
      ).finally(() => requests.mockRestore());
      if (!("blob" in result)) {
        throw new Error("Expected a multipart build to return the EPUB.");
      }
      const files = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
      const read = (suffix: string) =>
        new TextDecoder().decode(
          Object.entries(files).find(([name]) => name.endsWith(suffix))?.[1]
        );
      const opf = read(".opf");
      const hrefs = new Map(
        [...opf.matchAll(/<item .*?>/gsu)].map(([item]) => [
          attribute(item, "id"),
          attribute(item, "href"),
        ])
      );
      const spine = [...opf.matchAll(/<itemref .*?>/gsu)].map(([item]) =>
        hrefs.get(attribute(item, "idref"))
      );

      expect(spine).toHaveLength(ranges.at(-1)?.last ?? 0);

      const [toc] = read("nav.xhtml").split("</nav>");
      const links = [
        ...toc.matchAll(/<a [^>]*href="(?<href>[^"]+)"[^>]*>(?<title>[^<]+)/gu),
      ].map(({ groups }) => [
        groups?.title,
        spine.findIndex((href) => href && groups?.href.endsWith(href)) + 1,
      ]);

      expect(links).toStrictEqual(shown);
    }
  );

  it.each([
    ["split_policy", "split", "invalid_split_policy"],
    ["image_options", "{}", "invalid_image_options"],
    ["image_options", '[{"position":"left"}]', "invalid_image_options"],
    ["image_options", "[{}] {}", "invalid_image_options"],
    ["image_options", "[]", "invalid_image_options"],
    ["image_options", '[{"placement":"middle"}]', "invalid_image_options"],
    ["image_options", '[{"split":"sometimes"}]', "invalid_image_options"],
    ["image_options", '[{"rotation":45}]', "invalid_image_options"],
    ["image_options", '[{"background":"red"}]', "invalid_image_options"],
    ["blank_pages", '[{"before_image":2}]', "invalid_image_options"],
    [
      "blank_pages",
      '[{"before_image":1},{"before_image":0}]',
      "invalid_image_options",
    ],
    ["blank_pages", "[{}]", "invalid_image_options"],
    [
      "blank_pages",
      '[{"before_image":0,"rotation":90}]',
      "invalid_image_options",
    ],
  ])("rejects invalid %s values", async (field, value, code) => {
    const build = buildForm(1);
    build.set(field, value);

    await expect(
      readJSONError(await post(server, "/api/build", build))
    ).resolves.toStrictEqual(jsonError(400, code));
  });

  it("extracts normalized spine images in place of the original page pixels", async () => {
    const build = buildForm(0);
    const cover = png(120, 60);
    build.set("cover", "true");
    build.append(
      "images",
      new Blob([cover], { type: "image/png" }),
      "cover.png"
    );
    build.append(
      "images",
      new Blob([png(60, 80)], { type: "image/png" }),
      "body.png"
    );
    build.set("normalize_raster", "true");
    build.set("viewport", "manual");
    build.set("viewport_width", "45");
    build.set("viewport_height", "60");

    const built = await post(server, "/api/build", build);

    expect(built.status).toBe(200);

    const book = await built.blob();
    const extract = new FormData();
    extract.set("epub", book, "raster.epub");

    const extracted = await post(server, "/api/extract", extract);

    expect(extracted.status).toBe(200);

    const images = Object.values(
      unzipSync(new Uint8Array(await extracted.arrayBuffer()))
    );

    expect(images).toHaveLength(2);

    for (const image of images) {
      const header = new DataView(image.buffer, image.byteOffset);

      expect([header.getUint32(16), header.getUint32(20)]).toStrictEqual([
        45, 60,
      ]);
    }
  });

  it("rejects invalid custom JPEG quality in multipart requests", async () => {
    const form = buildForm(1);
    form.set("image_preset", "custom");
    form.set("image_max_long_edge", "30");
    form.set("image_jpeg_quality", "101");

    await expect(
      readJSONError(await post(server, "/api/build", form))
    ).resolves.toStrictEqual(jsonError(400, "invalid_image_quality"));
  });

  it("rejects raster normalization without a uniform fixed-layout canvas", async () => {
    const build = buildForm(1);
    build.set("normalize_raster", "true");
    build.set("viewport", "original");

    await expect(
      readJSONError(await post(server, "/api/build", build))
    ).resolves.toStrictEqual(jsonError(400, "invalid_raster_mode"));
  });

  it("rejects invalid manual viewport dimensions", async () => {
    const form = buildForm(1);
    form.set("viewport", "manual");
    form.set("viewport_width", "2147483648");
    form.set("viewport_height", "80");

    const response = await post(server, "/api/build", form);

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(400, "invalid_viewport_dimensions")
    );
  });

  it("rejects a request from another site", async () => {
    const response = await fetch(`${server.url}/api/build`, {
      body: buildForm(1),
      headers: { "Sec-Fetch-Site": "cross-site" },
      method: "POST",
    });

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(403, "forbidden")
    );
  });

  it("answers an error as JSON", async () => {
    const response = await post(server, "/api/extract", new FormData());

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(400, "missing_epub_file")
    );
  });

  it("takes an upload larger than 32 MiB and removes its temporary file", async () => {
    // Past the 10 MiB Go keeps in memory, so the file spills to TMPDIR.
    const form = new FormData();
    form.set(
      "epub",
      new Blob([new Uint8Array(40 * 1024 * 1024)]),
      "large.epub"
    );

    const response = await post(server, "/api/extract", form);

    // The whole body reached Go, which then found it is not an EPUB.
    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(400, "invalid_epub")
    );

    await waitFor(() => !hasTempFiles(), "the temporary file to go");

    expect(hasTempFiles()).toBeFalsy();
  });

  it("removes the temporary file of an upload the client abandons", async () => {
    const boundary = "epub-web-integration";
    const url = new URL(`${server.url}/api/extract`);
    const upload = request({
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        ...sameOrigin,
      },
      hostname: url.hostname,
      method: "POST",
      path: url.pathname,
      port: url.port,
    });
    upload.on("error", () => {
      // The abort below ends the request.
    });
    upload.write(
      `--${boundary}\r\nContent-Disposition: form-data; name="epub"; filename="a.epub"\r\nContent-Type: application/epub+zip\r\n\r\n`
    );
    // Enough to spill to disk, then the client goes away mid-upload.
    upload.write(Buffer.alloc(12 * 1024 * 1024));
    await waitFor(hasTempFiles, "the upload to reach a temporary file");
    upload.destroy();

    await waitFor(() => !hasTempFiles(), "the temporary file to go");

    expect(hasTempFiles()).toBeFalsy();

    const live = await fetch(`${server.url}/livez`);

    expect(live.status).toBe(200);
  });
});

describe("the API limits", () => {
  let server: RunningServer;

  beforeAll(async () => {
    server = await startServer({
      EPUB_WEB_MAX_PAGES: "2",
      EPUB_WEB_MAX_UPLOAD_SIZE: "1",
    });
  });

  afterAll(async () => {
    await server.stop();
  });

  it("rejects a request over EPUB_WEB_MAX_UPLOAD_SIZE", async () => {
    const form = new FormData();
    form.set("epub", new Blob([new Uint8Array(2 * 1024 * 1024)]), "a.epub");

    const response = await post(server, "/api/extract", form);

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(413, "request_too_large")
    );
  });

  it("counts the cover and both split halves against the page limit", async () => {
    const build = buildForm(1);
    build.set("cover", "true");
    build.append(
      "images",
      new Blob([png(121, 80)], { type: "image/png" }),
      "spread.png"
    );

    const response = await post(server, "/api/build", build);

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(400, "page_limit_exceeded")
    );

    build.set("split_policy", "keep");
    const kept = await post(server, "/api/build", build);

    expect(kept.status).toBe(200);

    build.set("image_options", '[{},{"split":"split"}]');
    const forced = await post(server, "/api/build", build);

    await expect(readJSONError(forced)).resolves.toStrictEqual(
      jsonError(400, "page_limit_exceeded")
    );
  });

  it("counts blanks against the page limit before and after splitting", async () => {
    const blank = '[{"before_image":1}]';
    const alongsideTwoImages = buildForm(2);
    alongsideTwoImages.set("blank_pages", blank);
    const alongsideSplitSpread = buildForm(1);
    alongsideSplitSpread.set("image_options", '[{"split":"split"}]');
    alongsideSplitSpread.set("blank_pages", blank);

    await expect(
      Promise.all(
        [alongsideTwoImages, alongsideSplitSpread].map(async (build) =>
          readJSONError(await post(server, "/api/build", build))
        )
      )
    ).resolves.toStrictEqual([
      jsonError(400, "page_limit_exceeded"),
      jsonError(400, "page_limit_exceeded"),
    ]);
  });

  it("rejects more pages than EPUB_WEB_MAX_PAGES", async () => {
    const response = await post(server, "/api/build", buildForm(3));

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(400, "page_limit_exceeded")
    );
  });
});

describe("the API timeout", () => {
  let server: RunningServer;

  beforeAll(async () => {
    server = await startServer({ EPUB_WEB_REQUEST_TIMEOUT: "1ns" });
  });

  afterAll(async () => {
    await server.stop();
  });

  it("answers 504 past EPUB_WEB_REQUEST_TIMEOUT", async () => {
    const response = await post(server, "/api/build", buildForm(1));

    await expect(readJSONError(response)).resolves.toStrictEqual(
      jsonError(504, "request_timeout")
    );
  });
});
