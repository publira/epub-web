import { randomUUID } from "node:crypto";

import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { png, sameOrigin } from "./fixtures";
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
        EPUB_WEB_MAX_PAGES: "2",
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
      const book = new Uint8Array(await built.arrayBuffer());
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
