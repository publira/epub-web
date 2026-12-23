import { readdir, readFile } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startServer } from "./server";
import type { RunningServer } from "./server";

const securityHeaders = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const getPage = async (
  server: RunningServer,
  path: string,
  headers: Record<string, string> = {}
) => {
  const response = await fetch(`${server.url}${path}`, { headers });
  return { html: await response.text(), response };
};

describe("the page", () => {
  let server: RunningServer;

  beforeAll(async () => {
    server = await startServer({
      EPUB_WEB_MAX_PAGES: "7",
      EPUB_WEB_SUPPORTED_LANGUAGES: "en,fr",
    });
  });

  afterAll(async () => {
    await server.stop();
  });

  it("renders in English without a language preference", async () => {
    const { html, response } = await getPage(server, "/");

    expect(response.status).toBe(200);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(
      "<title>EPUB Web | Image and EPUB converter</title>"
    );
  });

  it("names the other languages in the head", async () => {
    const { html } = await getPage(server, "/");

    for (const tag of [
      '<meta property="og:locale" content="en_US"/>',
      '<meta property="og:locale:alternate" content="ja_JP"/>',
      '<link rel="canonical" href="/"/>',
      '<link rel="alternate" hrefLang="en" href="/?lang=en"/>',
      '<link rel="alternate" hrefLang="ja" href="/?lang=ja"/>',
      '<link rel="alternate" hrefLang="x-default" href="/"/>',
    ]) {
      expect(html).toContain(tag);
    }
  });

  it("follows Accept-Language", async () => {
    const { html, response } = await getPage(server, "/", {
      "Accept-Language": "fr-FR, ja;q=0.8, en;q=0.5",
    });

    expect(html).toContain('<html lang="ja">');
    expect(html).toContain("<title>EPUB Web | 画像とEPUBの変換</title>");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("takes ?lang= over Accept-Language, remembers it, and names it in the canonical URL", async () => {
    const { html, response } = await getPage(server, "/?mode=extract&lang=ja", {
      "Accept-Language": "en",
    });

    expect(html).toContain('<html lang="ja">');
    expect(html).toContain('<link rel="canonical" href="/?lang=ja"/>');
    expect(response.headers.get("set-cookie")).toBe(
      "epub-web-locale=ja; Path=/; Max-Age=31536000; SameSite=Lax"
    );
    // ?mode=extract is the prerendered extract page.
    expect(html.match(/<a[^>]*aria-selected="true"[^>]*>/u)?.[0]).toMatch(
      /href="\?[^"]*mode=extract"/u
    );
  });

  it.each([
    {
      locale: "en",
      mode: "build",
      ownMessage: "Discard draft and delete files",
      otherMessage: "下書きを破棄してファイルを削除",
    },
    {
      locale: "ja",
      mode: "extract",
      ownMessage: "下書きを破棄してファイルを削除",
      otherMessage: "Discard draft and delete files",
    },
  ])(
    "renders the $locale $mode page with its selected messages",
    async ({ locale, mode, ownMessage, otherMessage }) => {
      const path = `/?lang=${locale}&mode=${mode}`;
      const { html, response } = await getPage(server, path);
      const segment = mode === "extract" ? `${locale}/extract` : locale;
      const flight = await readFile(
        new URL(
          `../.next/server/app/${segment}.segments/_full.segment.rsc`,
          import.meta.url
        ),
        "utf-8"
      );

      expect(response.status).toBe(200);
      expect(html).toContain(`<html lang="${locale}">`);
      expect(html).toMatch(
        /<a [^>]*href="https:\/\/pkg\.go\.dev\/github\.com\/publira\/epub"[^>]*>github\.com\/publira\/epub<\/a>/u
      );

      for (const payload of [html, flight]) {
        expect(payload).toContain(ownMessage);
        expect(payload).not.toContain(otherMessage);
        // The formatted footer is rendered on the server. Its source never
        // becomes a client message.
        expect(payload).not.toContain("{#link}");
      }
      for (const namespace of ["document", "footer", "noscript"]) {
        expect(flight).not.toContain(`"${namespace}":{`);
      }
    }
  );

  it("keeps both catalogs out of the client JavaScript", async () => {
    const chunks = new URL("../.next/static/chunks/", import.meta.url);
    const files = await readdir(chunks, { recursive: true });
    const scripts = await Promise.all(
      files
        .filter((file) => file.endsWith(".js"))
        .map((file) => readFile(new URL(file, chunks), "utf-8"))
    );

    expect(scripts.length).toBeGreaterThan(0);

    for (const script of scripts) {
      expect(script).not.toContain("Discard draft and delete files");
      expect(script).not.toContain("下書きを破棄してファイルを削除");
      expect(script).not.toContain("{#link}github.com/publira/epub{/link}");
    }
  });

  it("takes the remembered language over Accept-Language", async () => {
    const { html } = await getPage(server, "/", {
      "Accept-Language": "en",
      Cookie: "epub-web-locale=ja",
    });

    expect(html).toContain('<html lang="ja">');
    expect(html).toContain('<link rel="canonical" href="/"/>');
  });

  it("redirects an internal path to the public URL that renders it", async () => {
    const response = await fetch(`${server.url}/ja/extract`, {
      redirect: "manual",
    });

    expect([response.status, response.headers.get("location")]).toStrictEqual([
      308,
      "/?lang=ja&mode=extract",
    ]);
  });

  it("has no page for a language without a catalog", async () => {
    const { response } = await getPage(server, "/xx");

    expect(response.status).toBe(404);
  });

  it("passes the limits of the running environment to the UI", async () => {
    const { html } = await getPage(server, "/");

    expect(html).toContain("Up to 7 pages per EPUB");
    expect(html).toContain('<option value="fr">');
  });

  it("is never stored by a shared cache", async () => {
    const { response } = await getPage(server, "/");

    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("cache-control")).toContain("private");
  });

  it("sends the security headers", async () => {
    const { response } = await getPage(server, "/");

    expect(
      Object.fromEntries(
        Object.keys(securityHeaders).map((name) => [
          name,
          response.headers.get(name),
        ])
      )
    ).toStrictEqual(securityHeaders);
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("does not offer the removed configuration endpoint", async () => {
    const response = await fetch(`${server.url}/api/config`);

    expect(response.status).toBe(404);
  });
});

describe("the page with a public URL", () => {
  let server: RunningServer;

  beforeAll(async () => {
    server = await startServer({
      EPUB_WEB_PUBLIC_URL: "https://epub.example.com/",
    });
  });

  afterAll(async () => {
    await server.stop();
  });

  it("names absolute canonical and alternate URLs", async () => {
    const { html } = await getPage(server, "/?lang=en");

    expect(html).toContain(
      '<link rel="canonical" href="https://epub.example.com/?lang=en"/>'
    );
    expect(html).toContain(
      '<link rel="alternate" hrefLang="ja" href="https://epub.example.com/?lang=ja"/>'
    );
    expect(html).toContain(
      '<link rel="alternate" hrefLang="x-default" href="https://epub.example.com/"/>'
    );
  });
});
