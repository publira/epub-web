import { createHash, randomUUID } from "node:crypto";

import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { png, readJSONError, sameOrigin } from "./fixtures";
import { startServer } from "./server";
import type { RunningServer } from "./server";

interface Grant {
  id: string;
  url: string;
  headers: Record<string, string[]>;
}

const put = (grant: Grant, body: Uint8Array<ArrayBuffer>) =>
  fetch(grant.url, {
    body,
    headers: Object.fromEntries(
      Object.entries(grant.headers).map(([key, value]) => [
        key,
        value.join(", "),
      ])
    ),
    method: "PUT",
  });

const status = async (response: Promise<Response>) => {
  const { status: code } = await response;
  return code;
};

const fileFor = (name: string, data: Uint8Array) => ({
  id: randomUUID(),
  name,
  size: data.byteLength,
});

const cookieHeader = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("__Host-epub-web-upload=")) ?? "";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const mebibyte = 1024 * 1024;

const getDownload = async (response: Response) => {
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const body = await response.text();
  expect(body.length).toBeLessThan(4096);
  return JSON.parse(body) as { filename: string; url: string };
};

const readPageMarkup = async (response: Response) => {
  const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
  return Object.fromEntries(
    Object.entries(archive)
      .filter(([name]) => name.startsWith("item/xhtml/"))
      .map(([name, content]) => [name, text(content)])
  );
};

// Run against a disposable private bucket on the production storage provider.
describe.runIf(Boolean(process.env.EPUB_WEB_S3_BUCKET))(
  "direct uploads against S3",
  () => {
    let server: RunningServer;
    let cookie: string;
    let foreignCookie: string;

    const requireSuccess = async (response: Promise<Response>) => {
      const result = await response;
      if (!result.ok) {
        throw new Error(
          `Unexpected response ${result.status} for ${new URL(result.url).pathname}\n${server.logs()}`
        );
      }
      return result;
    };

    const visit = () => requireSuccess(fetch(`${server.url}/?lang=en`));
    beforeAll(async () => {
      server = await startServer({
        EPUB_WEB_MAX_IMAGE_LONG_EDGE: "100",
        EPUB_WEB_MAX_PAGES: "3",
        EPUB_WEB_MAX_UPLOAD_SIZE: "40",
        EPUB_WEB_S3_PRESIGN_TTL: "60s",
        EPUB_WEB_UPLOAD_SESSION_SECRET: Buffer.alloc(32, 13).toString(
          "base64url"
        ),
      });
      const pages = await Promise.all([visit(), visit()]);
      [cookie, foreignCookie] = pages.map(
        (page) => cookieHeader(page).split(";")[0]
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    const post = (
      path: string,
      body: object,
      session = cookie,
      origin = server.url
    ) =>
      fetch(`${server.url}/api${path}`, {
        body: JSON.stringify(body),
        headers: {
          ...sameOrigin,
          "Content-Type": "application/json",
          Cookie: session,
          Origin: origin,
        },
        method: "POST",
      });

    const sign = async (
      mode: "build" | "extract",
      files: ReturnType<typeof fileFor>[]
    ) => {
      const project = randomUUID();
      const response = await requireSuccess(
        post("/v1/uploads", { files, mode, project })
      );
      const grants = (await response.json()) as Grant[];
      return { grants, refs: { assets: files.map(({ id }) => id), project } };
    };

    const uploadImages = async (images: Uint8Array<ArrayBuffer>[]) => {
      const { grants, refs } = await sign(
        "build",
        images.map((image, i) => fileFor(`page-${i + 1}.png`, image))
      );
      await Promise.all(
        grants.map((grant, i) => requireSuccess(put(grant, images[i])))
      );
      const confirmed = await requireSuccess(post("/v1/uploads/confirm", refs));
      await expect(confirmed.json()).resolves.toStrictEqual(refs.assets);
      return refs;
    };

    it("sets a private, authenticated cookie on the first visit", async () => {
      const response = await visit();
      expect(cookieHeader(response)).toMatch(/HttpOnly; Secure; SameSite=Lax/u);
      expect(response.headers.get("cache-control")).toContain("private");
      expect(cookie).not.toBe(foreignCookie);
    });

    it("rejects a different size at ingress, renews an authorized grant and prevents overwrite", async () => {
      const image = png(40, 50);
      const {
        grants: [grant],
        refs,
      } = await sign("build", [fileFor("page.png", image)]);
      await expect(status(post("/build", refs))).resolves.toBe(409);
      await expect(
        status(put(grant, new Uint8Array(image.length + 1)))
      ).resolves.toBeGreaterThanOrEqual(400);
      const unconfirmed = await requireSuccess(
        post("/v1/uploads/confirm", refs)
      );
      await expect(unconfirmed.json()).resolves.toStrictEqual([]);

      const renewed = await requireSuccess(post("/v1/uploads/renew", refs));
      const [renewal] = (await renewed.json()) as Grant[];
      await requireSuccess(put(renewal, image));
      await expect(status(put(grant, image))).resolves.toBe(412);
    });

    it("isolates drafts and rejects cross-origin requests and discarded references", async () => {
      const image = png(40, 50);
      const {
        grants: [grant],
        refs,
      } = await sign("build", [fileFor("page.png", image)]);
      await expect(
        status(post("/v1/uploads/renew", refs, foreignCookie))
      ).resolves.toBe(404);
      await expect(
        status(
          post("/v1/uploads/confirm", refs, cookie, "https://another.example")
        )
      ).resolves.toBe(403);
      await requireSuccess(put(grant, image));
      await requireSuccess(post("/v1/uploads/confirm", refs));
      await expect(status(post("/build", refs, foreignCookie))).resolves.toBe(
        404
      );
      await requireSuccess(
        post("/v1/uploads/discard", { assets: [], project: refs.project })
      );
      await expect(status(put(grant, image))).resolves.toBe(412);
      await expect(status(post("/build", refs))).resolves.toBe(404);
    });

    it("builds an EPUB and extracts its images using confirmed objects", async () => {
      const image = png(40, 50);
      const {
        grants: [grant],
        refs,
      } = await sign("build", [fileFor("page.png", image)]);
      await requireSuccess(put(grant, image));
      const confirmed = await requireSuccess(post("/v1/uploads/confirm", refs));
      await expect(confirmed.json()).resolves.toStrictEqual(refs.assets);
      const built = await requireSuccess(
        post("/build", {
          ...refs,
          title: "直接アップロード",
          viewport: "manual",
          viewport_width: "123",
          viewport_height: "456",
        })
      );
      const { url } = await getDownload(built);
      const downloaded = await requireSuccess(fetch(url));
      const book = new Uint8Array(await downloaded.arrayBuffer());
      const pages = Object.entries(unzipSync(book)).filter(([name]) =>
        name.startsWith("item/xhtml/")
      );
      expect(pages).toHaveLength(1);
      const [[, page]] = pages;
      expect(new TextDecoder().decode(page)).toContain(
        'content="width=123, height=456"'
      );

      const {
        grants: [bookGrant],
        refs: extractRefs,
      } = await sign("extract", [fileFor("本.epub", book)]);
      await requireSuccess(put(bookGrant, book));
      await requireSuccess(post("/v1/uploads/confirm", extractRefs));
      const extracted = await requireSuccess(post("/extract", extractRefs));
      expect(extracted.headers.get("content-type")).toBe("application/zip");
      expect(
        Object.keys(unzipSync(new Uint8Array(await extracted.arrayBuffer())))
      ).toHaveLength(1);
    });

    it("builds a private EPUB larger than 32 MiB from a small request in the requested order", async () => {
      const images = [
        png(40, 50, 11 * mebibyte),
        png(50, 65, 11 * mebibyte),
        png(55, 70, 11 * mebibyte),
      ];
      const refs = await uploadImages(images);
      const title = "直接アップロード";
      const response = await requireSuccess(
        post("/build", {
          ...refs,
          assets: refs.assets.toReversed(),
          authors: ["Author One", "著者"],
          cover: true,
          direction: "ltr",
          language: "ja",
          layout: "pre-paginated",
          spread: "left",
          title,
        })
      );
      const { filename, url } = await getDownload(response);
      expect(filename).toBe(`${title}.epub`);
      const unsigned = new URL(url);
      const lifetime = Number(unsigned.searchParams.get("X-Amz-Expires"));
      unsigned.search = "";
      const download = await requireSuccess(fetch(url));
      const book = new Uint8Array(await download.arrayBuffer());
      expect({
        disposition: download.headers.get("content-disposition"),
        large: book.byteLength > 32 * mebibyte,
        private: (await status(fetch(unsigned))) >= 400,
        shortLived: lifetime > 0 && lifetime <= 60,
        type: download.headers.get("content-type"),
      }).toStrictEqual({
        disposition: expect.stringContaining(encodeURIComponent(filename)),
        large: true,
        private: true,
        shortLived: true,
        type: "application/epub+zip",
      });
      const files = unzipSync(book);
      expect(text(files.mimetype)).toBe("application/epub+zip");
      const opf = text(files["item/standard.opf"]);
      for (const field of [
        title,
        "Author One",
        "著者",
        ">ja</dc:language>",
        'page-progression-direction="ltr"',
        "pre-paginated",
        "cover-image",
        "page-spread-left",
      ]) {
        expect(opf).toContain(field);
      }
      // The first referenced asset is the cover. The two body dimensions
      // tie, so automatic sizing picks the first body image in this order.
      expect(text(files["item/xhtml/p-001.xhtml"])).toContain(
        'content="width=50, height=65"'
      );
      expect(
        ["p-001", "p-002", "p-003"].map((id) =>
          digest(files[`item/image/${id}.png`])
        )
      ).toStrictEqual(images.toReversed().map(digest));
    }, 60_000);

    it("matches multipart viewports and spread splitting for every sizing mode", async () => {
      const inputs = [png(71, 45), png(40, 50)];
      const refs = await uploadImages(inputs);
      const viewports = [
        { layout: "pre-paginated", viewport: "auto" },
        {
          layout: "pre-paginated",
          viewport: "manual",
          viewport_width: "123",
          viewport_height: "456",
        },
        { layout: "pre-paginated", viewport: "original" },
        { layout: "reflowable", viewport: "manual", viewport_width: "ignored" },
      ];
      for (const options of viewports) {
        const form = new FormData();
        for (const [i, image] of inputs.entries()) {
          form.append("images", new Blob([image]), `page-${i + 1}.png`);
        }
        for (const [key, value] of Object.entries(options)) {
          form.set(key, value);
        }
        /* oxlint-disable eslint/no-await-in-loop -- reuse the same project after each conversion releases it */
        const [direct, multipart] = await Promise.all([
          requireSuccess(post("/build", { ...refs, ...options })),
          requireSuccess(
            fetch(`${server.url}/api/build`, {
              body: form,
              headers: sameOrigin,
              method: "POST",
            })
          ),
        ]);
        const { url } = await getDownload(direct);
        const result = await readPageMarkup(await requireSuccess(fetch(url)));
        expect(Object.keys(result)).toHaveLength(3);
        expect(result).toStrictEqual(await readPageMarkup(multipart));
        /* oxlint-enable eslint/no-await-in-loop */
      }
    });

    it("reports validation errors without publishing an output and permits a corrected retry", async () => {
      const refs = await uploadImages([png(40, 60), new Uint8Array([1, 2, 3])]);
      const error = await readJSONError(await post("/build", refs));
      expect(error).toStrictEqual({
        body: {
          code: "invalid_image",
          message: "Failed to parse image dimensions.",
        },
        contentType: "application/json",
        status: 400,
      });
      const expired = await post("/build", refs, "");
      expect(expired.status).toBe(401);
      const invalid = await post("/build", {
        ...refs,
        assets: [refs.assets[0], refs.assets[0]],
      });
      expect(invalid.status).toBe(400);
      const retry = await requireSuccess(
        post("/build", { ...refs, assets: [refs.assets[0]] })
      );
      const { url } = await getDownload(retry);
      await requireSuccess(fetch(url));
    });

    it("enforces the logical aggregate limit during upload admission", async () => {
      const response = await post("/v1/uploads", {
        files: Array.from({ length: 3 }, () => ({
          id: randomUUID(),
          name: "page.png",
          size: 14 * mebibyte,
        })),
        mode: "build",
        project: randomUUID(),
      });
      await expect(readJSONError(response)).resolves.toStrictEqual({
        body: { code: "request_too_large", message: "Request too large." },
        contentType: "application/json",
        status: 413,
      });
    });

    it("atomically enforces the page limit across concurrent grants", async () => {
      const project = randomUUID();
      const submit = () =>
        post("/v1/uploads", {
          files: Array.from({ length: 2 }, () =>
            fileFor("page.png", new Uint8Array(100))
          ),
          mode: "build",
          project,
        });
      const results = await Promise.all([status(submit()), status(submit())]);
      expect(results.toSorted()).toStrictEqual([200, 400]);
    });
  }
);
