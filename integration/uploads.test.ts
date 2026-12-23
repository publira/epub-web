import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { gzipSync } from "node:zlib";

import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ExtractMetadata } from "#lib/publication";

import { gif, png, readJSONError, sameOrigin } from "./fixtures";
import { startServer } from "./server";
import type { RunningServer } from "./server";

interface Grant {
  id: string;
  url: string;
  headers: Record<string, string[]>;
  encryption?: number;
}

const envelopePrefix = Buffer.from("EPWE\u0001", "latin1");
const envelopeOverhead = 33;

const associatedData = (project: string, asset: string) =>
  Buffer.concat([
    envelopePrefix,
    ...[project, asset].map((id) => Buffer.from(id.replaceAll("-", ""), "hex")),
  ]);

/** Writes the envelope independently of the browser's implementation. */
const encrypt = (
  key: Buffer,
  project: string,
  asset: string,
  data: Uint8Array
) => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associatedData(project, asset));
  return new Uint8Array(
    Buffer.concat([
      envelopePrefix,
      nonce,
      cipher.update(data),
      cipher.final(),
      cipher.getAuthTag(),
    ])
  );
};

const decrypt = (
  key: Buffer,
  project: string,
  asset: string,
  envelope: Buffer
) => {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    envelope.subarray(5, 17)
  );
  decipher.setAAD(associatedData(project, asset));
  decipher.setAuthTag(envelope.subarray(-16));
  return new Uint8Array(
    Buffer.concat([
      decipher.update(envelope.subarray(17, -16)),
      decipher.final(),
    ])
  );
};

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

  return JSON.parse(body) as {
    asset?: string;
    filename: string;
    project?: string;
    size?: number;
    url: string;
  };
};

interface Extraction {
  archive: string;
  chapters?: { imageIndex: number; title: string }[];
  filename: string;
  images: { id: string; name: string; mimeType: string; size: number }[];
  metadata: ExtractMetadata;
  project: string;
  readingDirection: "ltr" | "rtl";
  spreadStartIndex: number;
  title: string;
  url: string;
}

const readExtraction = async (res: Response) => {
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(res.headers.get("X-EPUB-Image-MIME-Types")).toBeNull();

  const body = await res.text();

  expect(body.length).toBeLessThan(4096);

  return JSON.parse(body) as Extraction;
};

const readEPUB = async (response: Response) =>
  unzipSync(new Uint8Array(await response.arrayBuffer()));

const firstPNG = (archive: ReturnType<typeof unzipSync>) =>
  Object.entries(archive).find(([name]) => name.endsWith(".png"))?.[1];

// Run against a disposable private bucket on the selected storage provider.
const gcs = Boolean(process.env.EPUB_WEB_GCS_BUCKET);
const signature = gcs ? "Goog" : "Amz";

const configured = gcs || Boolean(process.env.EPUB_WEB_S3_BUCKET);
const masterKey = Buffer.alloc(32, 14).toString("base64url");

describe.runIf(configured).each([
  { encrypted: false, label: "plain" },
  { encrypted: true, label: "encrypted" },
])(`$label direct uploads against ${gcs ? "GCS" : "S3"}`, ({ encrypted }) => {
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
      EPUB_WEB_GCS_PRESIGN_TTL: "60s",
      EPUB_WEB_MAX_IMAGE_LONG_EDGE: "100",
      EPUB_WEB_MAX_PAGES: "3",
      EPUB_WEB_MAX_UPLOAD_SIZE: "40",
      EPUB_WEB_S3_PRESIGN_TTL: "60s",
      EPUB_WEB_STORAGE_ENCRYPTION_KEY: encrypted ? masterKey : "",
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
    origin = server.url,
    method = "POST"
  ) =>
    fetch(`${server.url}/api${path}`, {
      body: JSON.stringify(body),
      headers: {
        ...sameOrigin,
        "Content-Type": "application/json",
        Cookie: session,
        Origin: origin,
      },
      method,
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

  const getKey = async (project: string, session = cookie) => {
    const response = await requireSuccess(
      post("/v1/uploads/key", { project }, session)
    );
    const { key } = (await response.json()) as { key: string };
    return Buffer.from(key, "base64");
  };

  /** What a browser sends for the grant: the image itself or its envelope. */
  const seal = async (
    project: string,
    grant: Grant,
    image: Uint8Array<ArrayBuffer>,
    session = cookie
  ) => {
    expect(grant.encryption).toBe(encrypted ? 1 : undefined);

    return encrypted
      ? encrypt(await getKey(project, session), project, grant.id, image)
      : image;
  };

  const uploadImages = async (images: Uint8Array<ArrayBuffer>[]) => {
    const { grants, refs } = await sign(
      "build",
      images.map((image, i) => fileFor(`page-${i + 1}.png`, image))
    );
    await Promise.all(
      grants.map(async (grant, i) =>
        requireSuccess(put(grant, await seal(refs.project, grant, images[i])))
      )
    );
    const confirmed = await requireSuccess(post("/v1/uploads/confirm", refs));

    await expect(confirmed.json()).resolves.toStrictEqual(refs.assets);

    return refs;
  };

  const uploadBook = async (name: string, book: Uint8Array<ArrayBuffer>) => {
    const {
      grants: [grant],
      refs,
    } = await sign("extract", [fileFor(name, book)]);
    await requireSuccess(put(grant, book));
    await requireSuccess(post("/v1/uploads/confirm", refs));
    return refs;
  };

  const extractDownload = (project: string, asset: string, session = cookie) =>
    fetch(
      `${server.url}/api/v1/uploads/download?${new URLSearchParams({ asset, project })}`,
      {
        headers: { ...sameOrigin, Cookie: session },
        redirect: "manual",
      }
    );

  it("sets a private, authenticated cookie on the first visit", async () => {
    const response = await visit();

    expect(cookieHeader(response)).toMatch(/HttpOnly; Secure; SameSite=Lax/u);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(cookie).not.toBe(foreignCookie);
  });

  it("resumes completed uploads and outputs, rejects stale writes, and discards the saved draft", async () => {
    const path = "/v1/uploads/draft";
    const [session] = cookieHeader(await visit()).split(";");
    const request = (method: string, body: object) =>
      post(path, body, session, server.url, method);
    const initial = await requireSuccess(request("POST", {}));
    const scope = (await initial.json()) as {
      scope: string;
      revision: string;
    };
    const version = ({ revision }: { revision: string }) => ({
      revision,
      scope: scope.scope,
    });

    const project = randomUUID();
    const image = png(40, 50);
    const file = fileFor("draft.png", image);
    const grantResponse = await requireSuccess(
      post("/v1/uploads", { files: [file], mode: "build", project }, session)
    );
    const [grant] = (await grantResponse.json()) as Grant[];
    await requireSuccess(
      put(grant, await seal(project, grant, image, session))
    );
    const input = { asset: file.id, kind: "input", project };
    const document = {
      editor: { title: "Recovery test" },
      projects: [project],
      refs: [input],
      version: 1,
    };
    const saved = await requireSuccess(
      request("PUT", { ...version(scope), document })
    );
    const savedVersion = version((await saved.json()) as typeof scope);
    const reopened = await requireSuccess(request("POST", {}));
    const resumed = await requireSuccess(
      request("POST", { resume: savedVersion })
    );

    expect({
      reopened: await reopened.json(),
      restored: await resumed.json(),
      cacheControl: resumed.headers.get("cache-control"),
    }).toMatchObject({
      reopened: { ...savedVersion, saved: true },
      restored: {
        available: [input],
        discarded: [],
        document,
        encrypted: encrypted ? [project] : [],
      },
      cacheControl: "private, no-store",
    });

    const foreign = status(post(path, { resume: savedVersion }, foreignCookie));

    const built = await getDownload(
      await requireSuccess(
        post(
          "/build",
          { assets: [file.id], project, title: document.editor.title },
          session
        )
      )
    );
    const output = { asset: built.asset, kind: "output", project };
    const updated = await requireSuccess(
      fetch(`${server.url}/api${path}`, {
        body: new Uint8Array(
          gzipSync(
            JSON.stringify({
              ...savedVersion,
              document: {
                ...document,
                editor: {
                  ...document.editor,
                  description: "draft ".repeat(12_000),
                },
                refs: [input, output],
              },
            })
          )
        ),
        headers: {
          ...sameOrigin,
          "Content-Encoding": "gzip",
          "Content-Type": "application/json",
          Cookie: session,
          Origin: server.url,
        },
        method: "PUT",
      })
    );
    const current = version((await updated.json()) as typeof scope);
    const restored = await requireSuccess(request("POST", { resume: current }));

    expect({
      built,
      foreign: await foreign,
      restored: await restored.json(),
      stale: await status(request("PUT", { ...savedVersion, document })),
    }).toMatchObject({
      built: { asset: expect.any(String), project },
      foreign: 401,
      restored: { available: [input, output] },
      stale: 409,
    });

    const download = () =>
      fetch(
        `${server.url}/api/v1/uploads/download?${new URLSearchParams({ asset: built.asset ?? "", kind: "output", project })}`,
        { headers: { ...sameOrigin, Cookie: session }, redirect: "manual" }
      );
    const redirected = await download();
    const location = redirected.headers.get("location");
    const epub = await readEPUB(await requireSuccess(fetch(location ?? "")));

    expect({ code: redirected.status, page: firstPNG(epub) }).toStrictEqual({
      code: 307,
      page: image,
    });

    await requireSuccess(request("DELETE", current));
    const discarded = await requireSuccess(request("POST", {}));

    expect({
      discarded: await discarded.json(),
      download: await status(download()),
      stale: await status(request("PUT", { ...current, document })),
    }).toMatchObject({
      discarded: { deleting: false, saved: false },
      download: 404,
      stale: 409,
    });
  });

  it("rejects a different size at ingress, renews an authorized grant and prevents overwrite", async () => {
    const image = png(40, 50);
    const {
      grants: [grant],
      refs,
    } = await sign("build", [fileFor("page.png", image)]);

    await expect(status(post("/build", refs))).resolves.toBe(409);

    const unsigned = new URL(grant.url);
    unsigned.search = "";

    await expect(
      status(put({ ...grant, url: unsigned.href }, image))
    ).resolves.toBeGreaterThanOrEqual(400);

    const body = await seal(refs.project, grant, image);

    await expect(
      status(put(grant, new Uint8Array(body.length + 1)))
    ).resolves.toBeGreaterThanOrEqual(400);

    const unconfirmed = await requireSuccess(post("/v1/uploads/confirm", refs));

    await expect(unconfirmed.json()).resolves.toStrictEqual([]);

    const renewed = await requireSuccess(post("/v1/uploads/renew", refs));
    const [renewal] = (await renewed.json()) as Grant[];
    await requireSuccess(
      put(renewal, await seal(refs.project, renewal, image))
    );

    await expect(status(put(grant, body))).resolves.toBe(412);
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

    const body = await seal(refs.project, grant, image);
    await requireSuccess(put(grant, body));
    await requireSuccess(post("/v1/uploads/confirm", refs));

    await expect(status(post("/build", refs, foreignCookie))).resolves.toBe(
      404
    );

    await requireSuccess(
      post("/v1/uploads/discard", { assets: [], project: refs.project })
    );

    await expect(status(put(grant, body))).resolves.toBe(412);
    await expect(status(post("/build", refs))).resolves.toBe(404);
  });

  it("prevents a previously signed PUT from creating an input after discard", async () => {
    const image = png(40, 50);
    const {
      grants: [grant],
      refs,
    } = await sign("build", [fileFor("not-uploaded.png", image)]);
    const body = await seal(refs.project, grant, image);

    await expect(status(post("/v1/uploads/discard", refs))).resolves.toBe(204);
    await expect(status(put(grant, body))).resolves.toBe(412);
    await expect(status(post("/v1/uploads/renew", refs))).resolves.toBe(404);
  });

  it("clears an input behind an issued GET and keeps its PUT revoked", async () => {
    const image = png(40, 50);
    const file = fileFor("discarded.png", image);
    const {
      grants: [grant],
      refs,
    } = await sign("build", [file]);

    const body = await seal(refs.project, grant, image);
    await requireSuccess(put(grant, body));
    await requireSuccess(post("/v1/uploads/confirm", refs));
    const query = new URLSearchParams({
      asset: file.id,
      kind: "input",
      project: refs.project,
    });
    const redirect = await fetch(
      `${server.url}/api/v1/uploads/download?${query}`,
      { headers: { ...sameOrigin, Cookie: cookie }, redirect: "manual" }
    );

    expect(redirect.status).toBe(307);

    const url = redirect.headers.get("location") ?? "";
    const download = await requireSuccess(fetch(url));

    expect(new Uint8Array(await download.arrayBuffer())).toStrictEqual(body);

    await requireSuccess(post("/v1/uploads/discard", refs));

    await expect(status(put(grant, body))).resolves.toBe(412);

    const sealed = await requireSuccess(fetch(url));
    const bytes = await sealed.arrayBuffer();

    expect(bytes.byteLength).toBe(0);
  });

  it("reuses a project slot after discarding at the session project limit", async () => {
    const [session] = cookieHeader(await visit()).split(";");
    const image = png(40, 50);
    const project = randomUUID();
    const signProject = (id: string) =>
      post(
        "/v1/uploads",
        { files: [fileFor("page.png", image)], mode: "build", project: id },
        session
      );
    const initial = await requireSuccess(signProject(project));
    const [grant] = (await initial.json()) as Grant[];
    const body = await seal(project, grant, image, session);
    for (let i = 1; i < 24; i += 1) {
      await requireSuccess(signProject(randomUUID())); // oxlint-disable-line eslint/no-await-in-loop -- fill the shared allowance without contending on the manifest
    }

    const next = randomUUID();

    await expect(signProject(next).then(readJSONError)).resolves.toMatchObject({
      body: { code: "upload_project_limit" },
      status: 413,
    });
    await expect(
      status(post("/v1/uploads/discard", { assets: [], project }, session))
    ).resolves.toBe(204);
    await expect(status(signProject(next))).resolves.toBe(200);
    await expect(status(signProject(project))).resolves.toBe(404);
    await expect(status(put(grant, body))).resolves.toBe(412);
  });

  it("inspects a confirmed EPUB only in its own session and reuses it for extraction", async () => {
    const form = new FormData();
    form.set("title", "Inspection sample");
    form.set(
      "images",
      new Blob([png(40, 50)], { type: "image/png" }),
      "page.png"
    );
    const built = await requireSuccess(
      fetch(`${server.url}/api/build`, {
        body: form,
        headers: sameOrigin,
        method: "POST",
      })
    );
    const book = new Uint8Array(await built.arrayBuffer());
    const extractRefs = await uploadBook("本.epub", book);

    await expect(
      status(post("/v1/inspect", extractRefs, foreignCookie))
    ).resolves.toBe(404);

    const inspected = await requireSuccess(post("/v1/inspect", extractRefs));

    expect(inspected.headers.get("cache-control")).toBe("private, no-store");
    await expect(inspected.json()).resolves.toMatchObject({
      summary: {
        imageCount: 1,
        spineCount: 1,
        viewports: [{ height: 50, pages: 1, width: 40 }],
      },
      version: "3.0",
    });

    await requireSuccess(post("/extract", extractRefs));
  });

  it("builds an EPUB and extracts its images using confirmed objects", async () => {
    const image = png(40, 50);
    const {
      grants: [grant],
      refs,
    } = await sign("build", [fileFor("page.png", image)]);
    await requireSuccess(put(grant, await seal(refs.project, grant, image)));
    const confirmed = await requireSuccess(post("/v1/uploads/confirm", refs));
    const confirmedAssets: unknown = await confirmed.json();
    const chapters = [{ imageIndex: 0, title: "第一章 / Chapter One" }];
    const built = await requireSuccess(
      post("/build", {
        ...refs,
        chapters,
        metadata: {
          creators: [{ name: "著者", fileAs: "ちょしゃ" }, { name: "Renée" }],
          descriptions: ["紹介\n二行目"],
          identifier: "urn:isbn:9781234567890",
          publishers: ["Éditions"],
        },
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
    const [[, page]] = pages;

    expect([confirmedAssets, pages.length, text(page)]).toStrictEqual([
      refs.assets,
      1,
      expect.stringContaining('content="width=123, height=456"'),
    ]);

    const extractRefs = await uploadBook("本.epub", book);
    const extracted = await readExtraction(
      await requireSuccess(post("/extract", extractRefs))
    );
    const zip = await requireSuccess(fetch(extracted.url));

    expect({
      decoded: Object.values(
        unzipSync(new Uint8Array(await zip.arrayBuffer()))
      ).map(digest),
      extracted,
      mime: zip.headers.get("content-type"),
    }).toMatchObject({
      decoded: [digest(image)],
      extracted: {
        chapters,
        filename: "本.zip",
        title: "直接アップロード",
        metadata: {
          creators: [{ name: "著者", fileAs: "ちょしゃ" }, { name: "Renée" }],
          descriptions: ["紹介\n二行目"],
          identifier: "urn:isbn:9781234567890",
          publishers: ["Éditions"],
        },
        spreadStartIndex: 1,
        images: [{ mimeType: "image/png", size: image.length }],
      },
      mime: "application/zip",
    });

    const [pageImage] = extracted.images;
    const redirect = await extractDownload(extracted.project, pageImage.id);
    const location = redirect.headers.get("Location");
    if (!location) {
      throw new Error(`Image preview did not redirect: ${redirect.status}`);
    }
    const preview = await requireSuccess(fetch(location));

    expect({
      disposition: preview.headers.get("content-disposition"),
      digest: digest(new Uint8Array(await preview.arrayBuffer())),
      mime: preview.headers.get("content-type"),
      redirect: redirect.status,
    }).toStrictEqual({
      disposition: expect.stringContaining(pageImage.name),
      digest: digest(image),
      mime: "image/png",
      redirect: 307,
    });

    const {
      title,
      language,
      layout,
      omitted: _omitted,
      ...metadata
    } = extracted.metadata;
    const reuse = {
      assets: [pageImage.id],
      chapters: extracted.chapters,
      language,
      layout,
      metadata,
      title,
      project: randomUUID(),
      sources: { [pageImage.id]: extracted.project },
    };
    const rebuilt = await getDownload(
      await requireSuccess(post("/build", reuse))
    );
    const rebuiltFile = await requireSuccess(fetch(rebuilt.url));
    const rebuiltFiles = unzipSync(
      new Uint8Array(await rebuiltFile.arrayBuffer())
    );
    const access = await Promise.all([
      status(extractDownload(extracted.project, extracted.archive)),
      status(extractDownload(extracted.project, pageImage.id, foreignCookie)),
      status(extractDownload(extracted.project, pageImage.id, "")),
      status(post("/build", reuse, foreignCookie)),
    ]);

    expect({
      access,
      digest: digest(rebuiltFiles["item/image/p-001.png"]),
      nav: text(rebuiltFiles["item/nav.xhtml"]),
      opf: text(rebuiltFiles["item/standard.opf"]),
    }).toStrictEqual({
      access: [307, 404, 401, 404],
      digest: digest(image),
      nav: expect.stringContaining(chapters[0].title),
      opf: expect.stringContaining("urn:isbn:9781234567890"),
    });

    await requireSuccess(
      post("/v1/uploads/discard", { assets: [], project: extracted.project })
    );
    const buildDiscard = await status(
      post("/v1/uploads/discard", {
        assets: [],
        project: refs.project,
      })
    );

    expect({
      buildDiscard,
      statuses: await Promise.all([
        status(post("/build", reuse)),
        status(extractDownload(extracted.project, pageImage.id)),
        status(fetch(extracted.url)),
        status(fetch(location)),
        status(fetch(url)),
      ]),
    }).toStrictEqual({
      buildDiscard: 204,
      statuses: [404, 404, 404, 404, 404],
    });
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
    const unsigned = new URL(url);
    const lifetime = Number(
      unsigned.searchParams.get(`X-${signature}-Expires`)
    );
    unsigned.search = "";
    const download = await requireSuccess(fetch(url));
    const book = new Uint8Array(await download.arrayBuffer());

    expect({
      disposition: download.headers.get("content-disposition"),
      filename,
      large: book.byteLength > 32 * mebibyte,
      private: (await status(fetch(unsigned))) >= 400,
      shortLived: lifetime > 0 && lifetime <= 60,
      type: download.headers.get("content-type"),
    }).toStrictEqual({
      disposition: expect.stringContaining(encodeURIComponent(filename)),
      filename: `${title}.epub`,
      large: true,
      private: true,
      shortLived: true,
      type: "application/epub+zip",
    });

    const files = unzipSync(book);
    const opf = text(files["item/standard.opf"]);
    const metadata = [
      title,
      "Author One",
      "著者",
      ">ja</dc:language>",
      'page-progression-direction="ltr"',
      "pre-paginated",
      "cover-image",
      "page-spread-left",
    ];

    // The body dimensions tie, so automatic sizing picks the first body image.
    expect({
      mime: text(files.mimetype),
      opf: metadata.filter((field) => opf.includes(field)),
      page: text(files["item/xhtml/p-001.xhtml"]),
      sources: ["p-001", "p-002", "p-003"].map((id) =>
        digest(files[`item/image/${id}.png`])
      ),
    }).toStrictEqual({
      mime: "application/epub+zip",
      opf: metadata,
      page: expect.stringContaining('content="width=50, height=65"'),
      sources: images.toReversed().map(digest),
    });

    const extractRefs = await uploadBook(`${title}.epub`, book);
    const extracted = await readExtraction(
      await requireSuccess(post("/extract", extractRefs))
    );

    expect(extracted).toMatchObject({
      filename: `${title}.zip`,
      images: images.toReversed().map((image, index) => ({
        mimeType: "image/png",
        name: `p-00${index + 1}.png`,
        size: image.length,
      })),
      readingDirection: "ltr",
      spreadStartIndex: 1,
      title,
    });

    const zip = await requireSuccess(fetch(extracted.url));
    const zipBytes = new Uint8Array(await zip.arrayBuffer());

    expect({
      disposition: zip.headers.get("content-disposition"),
      files: Object.values(unzipSync(zipBytes)).map(digest),
      large: zipBytes.byteLength > 32 * mebibyte,
    }).toStrictEqual({
      disposition: expect.stringContaining(
        encodeURIComponent(extracted.filename)
      ),
      files: images.toReversed().map(digest),
      large: true,
    });

    const [first, , last] = extracted.images;
    const selection = await requireSuccess(
      post("/v1/uploads/download", {
        assets: [last.id, first.id],
        project: extracted.project,
      })
    );
    const { url: selectedURL } = await getDownload(selection);
    const selected = await requireSuccess(fetch(selectedURL));

    expect(
      Object.values(
        unzipSync(new Uint8Array(await selected.arrayBuffer()))
      ).map(digest)
    ).toStrictEqual([digest(images[0]), digest(images[2])]);
  }, 120_000);

  it("rejects malformed EPUBs and expired sessions without returning download metadata", async () => {
    const refs = await uploadBook("invalid.epub", new Uint8Array([1, 2, 3]));

    await expect(status(post("/extract", refs, foreignCookie))).resolves.toBe(
      404
    );

    const data = `${randomUUID()}~1`;
    const mac = createHmac("sha256", Buffer.alloc(32, 13))
      .update(data)
      .digest("base64url");

    await expect(
      status(post("/extract", refs, `__Host-epub-web-upload=${data}.${mac}`))
    ).resolves.toBe(401);
    await expect(
      readJSONError(await post("/extract", refs))
    ).resolves.toStrictEqual({
      body: { code: "invalid_epub", message: "Failed to decode EPUB." },
      contentType: "application/json",
      status: 400,
    });
  });

  it("matches multipart viewports and spread splitting for every sizing mode", async () => {
    const inputs = [png(71, 45), png(40, 50)];
    const refs = await uploadImages(inputs);
    const viewports = [
      {
        layout: "pre-paginated",
        normalize_raster: true,
        viewport: "manual",
        viewport_width: "60",
        viewport_height: "80",
      },
      { layout: "pre-paginated", normalize_raster: true, viewport: "auto" },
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
        form.set(key, String(value));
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
      const file = await requireSuccess(fetch(url));
      const [directFiles, multipartFiles] = await Promise.all([
        readEPUB(file),
        readEPUB(multipart),
      ]);
      const pageFiles = (archive: typeof directFiles) =>
        Object.fromEntries(
          Object.entries(archive).filter(
            ([name]) =>
              name.startsWith("item/image/") || name.startsWith("item/xhtml/")
          )
        );

      expect(Object.keys(pageFiles(directFiles))).toHaveLength(6);
      expect(pageFiles(directFiles)).toStrictEqual(pageFiles(multipartFiles));
      /* oxlint-enable eslint/no-await-in-loop */
    }
  });

  it("regenerates from the original assets using the same quality settings as multipart", async () => {
    const source = png(40, 80, 8192);
    const refs = await uploadImages([source]);
    const options = {
      image_format: "auto",
      image_jpeg_quality: "75",
      image_max_long_edge: "24",
      image_preset: "custom",
    };
    const original = await getDownload(
      await requireSuccess(post("/build", refs))
    );

    const form = new FormData();
    form.set("images", new Blob([source], { type: "image/png" }), "page.png");
    for (const [key, value] of Object.entries(options)) {
      form.set(key, value);
    }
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
    const compressed = await getDownload(direct);
    const [before, after] = await Promise.all([
      requireSuccess(fetch(original.url)).then((response) =>
        response.arrayBuffer()
      ),
      requireSuccess(fetch(compressed.url)).then((response) =>
        response.arrayBuffer()
      ),
    ]);

    expect([original.size, compressed.size]).toStrictEqual([
      before.byteLength,
      after.byteLength,
    ]);
    expect(after.byteLength).toBeLessThan(before.byteLength);

    const directPNG = firstPNG(unzipSync(new Uint8Array(after)));
    const multipartPNG = firstPNG(await readEPUB(multipart));

    expect({
      originalPNG: firstPNG(unzipSync(new Uint8Array(before))),
      directPNG,
    }).toStrictEqual({ originalPNG: source, directPNG: multipartPNG });

    if (!directPNG) {
      throw new Error("No PNG in the compressed EPUB");
    }
    const dimensions = new DataView(directPNG.buffer, directPNG.byteOffset);

    expect([dimensions.getUint32(16), dimensions.getUint32(20)]).toStrictEqual([
      12, 24,
    ]);
    await expect(
      readJSONError(
        await post("/build", {
          ...refs,
          ...options,
          image_max_long_edge: "101",
        })
      )
    ).resolves.toMatchObject({
      status: 400,
      body: { code: "invalid_image_quality" },
    });
  });

  it("validates and corrects a profile build using the same confirmed inputs", async () => {
    const image = gif();
    const refs = await uploadImages([image]);
    const form = new FormData();
    form.set("images", new Blob([image], { type: "image/gif" }), "page.gif");
    form.set("profile", "ebpaj");

    const [direct, multipart] = await Promise.all([
      requireSuccess(post("/build", { ...refs, profile: "ebpaj" })),
      requireSuccess(
        fetch(`${server.url}/api/build`, {
          body: form,
          headers: sameOrigin,
          method: "POST",
        })
      ),
    ]);
    const header = "X-EPUB-Build-Profile";

    expect(direct.headers.get(header)).toBe(multipart.headers.get(header));
    expect(direct.headers.get(header)).toContain('"code":"imageName"');

    const original = await getDownload(direct);
    const originalArchive = await readEPUB(
      await requireSuccess(fetch(original.url))
    );

    expect(originalArchive["item/image/p-001.gif"]).toStrictEqual(image);

    const checked = await requireSuccess(
      post("/build", {
        ...refs,
        image_format: "jpeg",
        image_preset: "standard",
        profile: "ebpaj",
      })
    );

    expect(JSON.parse(checked.headers.get(header) ?? "null")).toStrictEqual({
      findings: [],
      profile: "ebpaj",
    });

    const corrected = await getDownload(checked);
    const correctedArchive = await readEPUB(
      await requireSuccess(fetch(corrected.url))
    );

    expect(correctedArchive["item/image/p-001.jpg"]).toBeDefined();
  });

  it("uses the same page edits for direct and multipart builds", async () => {
    const inputs = [png(70, 91), png(81, 65)];
    const refs = await uploadImages(inputs);
    const imageOptions = [
      { rotation: 90, split: "keep" },
      { placement: "center", background: "#ffeecc" },
    ];
    const blankPages = [{ before_image: 1, background: "#334455" }];
    const options = { direction: "ltr", split_policy: "keep" };
    const form = new FormData();
    form.set("image_options", JSON.stringify(imageOptions));
    form.set("blank_pages", JSON.stringify(blankPages));
    for (const [key, value] of Object.entries(options)) {
      form.set(key, value);
    }
    for (const [index, image] of inputs.entries()) {
      form.append("images", new Blob([image]), `page-${index + 1}.png`);
    }

    const [direct, multipart] = await Promise.all([
      requireSuccess(
        post("/build", {
          ...refs,
          ...options,
          image_options: imageOptions,
          blank_pages: blankPages,
        })
      ),
      requireSuccess(
        fetch(`${server.url}/api/build`, {
          body: form,
          headers: sameOrigin,
          method: "POST",
        })
      ),
    ]);
    const { url } = await getDownload(direct);
    const [directFiles, multipartFiles] = await Promise.all([
      requireSuccess(fetch(url)).then(readEPUB),
      readEPUB(multipart),
    ]);
    const pages = (files: typeof directFiles) =>
      Object.fromEntries(
        Object.entries(files).filter(
          ([name]) =>
            name.startsWith("item/image/") || name.startsWith("item/xhtml/")
        )
      );
    const spine = (files: typeof directFiles) =>
      text(files["item/standard.opf"]).match(/<spine[\s\S]*?<\/spine>/u)?.[0];

    expect(Object.keys(pages(directFiles))).toHaveLength(6);
    expect(pages(directFiles)).toStrictEqual(pages(multipartFiles));

    const directSpine = spine(directFiles);

    expect({
      directSpine,
      multipartSpine: spine(multipartFiles),
    }).toStrictEqual({
      directSpine: expect.stringContaining("rendition:page-spread-center"),
      multipartSpine: directSpine,
    });

    const overLimit = await post("/build", {
      ...refs,
      blank_pages: [...blankPages, ...blankPages],
    });

    await expect(readJSONError(overLimit)).resolves.toMatchObject({
      status: 400,
      body: { code: "page_limit_exceeded" },
    });

    const rejected = await post("/build", { ...refs, image_options: [{}] });

    await expect(readJSONError(rejected)).resolves.toMatchObject({
      status: 400,
      body: { code: "invalid_image_options" },
    });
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

  it.runIf(encrypted)(
    "stores ciphertext that only the owning session can decrypt",
    async () => {
      const image = png(40, 50);
      const refs = await uploadImages([image]);
      const [asset] = refs.assets;
      const redirect = await fetch(
        `${server.url}/api/v1/uploads/download?${new URLSearchParams({ asset, kind: "input", project: refs.project })}`,
        { headers: { ...sameOrigin, Cookie: cookie }, redirect: "manual" }
      );
      const url = redirect.headers.get("location") ?? "";
      const object = await requireSuccess(fetch(url));
      const stored = Buffer.from(await object.arrayBuffer());
      const response = await requireSuccess(
        post("/v1/uploads/key", { project: refs.project })
      );
      const { key } = (await response.clone().json()) as { key: string };
      const secret = Buffer.from(key, "base64");

      expect({
        cacheControl: response.headers.get("cache-control"),
        crossOrigin: await status(
          post(
            "/v1/uploads/key",
            { project: refs.project },
            cookie,
            "https://another.example"
          )
        ),
        foreign: await status(
          post("/v1/uploads/key", { project: refs.project }, foreignCookie)
        ),
        leaked: [url, server.logs()].some((output) =>
          [key, secret.toString("base64url"), masterKey].some((value) =>
            output.includes(value)
          )
        ),
        opened: decrypt(secret, refs.project, asset, stored),
        readable: stored.includes(Buffer.from("IHDR")),
        size: stored.length,
      }).toStrictEqual({
        cacheControl: "private, no-store",
        crossOrigin: 403,
        foreign: 404,
        leaked: false,
        opened: image,
        readable: false,
        size: image.length + envelopeOverhead,
      });

      await requireSuccess(
        post("/v1/uploads/discard", { assets: [], project: refs.project })
      );

      await expect(
        status(post("/v1/uploads/key", { project: refs.project }))
      ).resolves.toBe(404);
    }
  );

  it.runIf(encrypted)(
    "refuses objects that were not encrypted for their asset",
    async () => {
      const image = png(40, 50);
      const { grants, refs } = await sign("build", [
        fileFor("swapped.png", image),
        fileFor("plain.png", image),
      ]);
      const [swapped, plain] = grants;
      const bodies = [
        await seal(refs.project, { ...swapped, id: plain.id }, image),
        new Uint8Array([...image, ...new Uint8Array(envelopeOverhead)]),
      ];
      await Promise.all(
        grants.map((grant, i) => requireSuccess(put(grant, bodies[i])))
      );
      await requireSuccess(post("/v1/uploads/confirm", refs));
      for (const id of refs.assets) {
        const failed = await post("/build", { ...refs, assets: [id] }); // oxlint-disable-line eslint/no-await-in-loop -- one conversion at a time holds the project

        // oxlint-disable-next-line eslint/no-await-in-loop -- reads the response above
        await expect(readJSONError(failed)).resolves.toMatchObject({
          body: { code: "upload_decryption_failed" },
          status: 409,
        });
      }
    }
  );
});
