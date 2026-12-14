import { createHash } from "node:crypto";

import { gunzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { encodeEditorDraft } from "./editor-draft";

const status = {
  revision: "cca87368-bf06-40a0-8307-939705735789",
  scope: "922efca4-2d1a-496c-b63a-4a35a7907091",
};
const writeId = "5d9ce635-6ac1-4b90-85ad-fca1e78a71eb";
const supersedes = "1f89c236-65e0-4548-80cf-318f0a865158";
const makeDocument = (text: string) => ({
  editor: { text },
  projects: [],
  refs: [],
  version: 1 as const,
});
const encode = (value: string) =>
  encodeEditorDraft(status, makeDocument(value), writeId, supersedes);
const emptyWireSize = JSON.stringify({
  ...status,
  document: makeDocument(""),
  supersedes,
  writeId,
}).length;
const keepaliveLimit = 60 * 1024;
const documentLimit = 192 * 1024;

describe(encodeEditorDraft, () => {
  it("uses plain JSON through the keepalive limit and compresses above it", async () => {
    const remaining = keepaliveLimit - emptyWireSize;
    const text =
      "é".repeat(Math.floor(remaining / 2)) + "a".repeat(remaining % 2);
    const plain = encode(text);
    expect(plain?.compressed).toBeUndefined();
    const plainBytes = await new Response(plain?.body).bytes();
    expect(plainBytes.byteLength).toBe(keepaliveLimit);

    const larger = `${text}a`;
    const zipped = encode(larger);
    expect(zipped?.compressed).toBeTruthy();
    const body = await new Response(zipped?.body).bytes();
    expect(body.byteLength).toBeLessThanOrEqual(keepaliveLimit);
    const decoded: unknown = JSON.parse(
      new TextDecoder().decode(gunzipSync(body))
    );
    expect(decoded).toStrictEqual({
      ...status,
      document: makeDocument(larger),
      supersedes,
      writeId,
    });
  });

  it("accepts the exact document limit and rejects one byte above it", () => {
    const text = "a".repeat(documentLimit - emptyWireSize);
    expect(encode(text)?.compressed).toBeTruthy();
    expect(encode(`${text}a`)).toBeNull();
  });

  it("rejects a document that still exceeds the keepalive limit after gzip", () => {
    const text = Array.from({ length: 2048 }, (_, index) =>
      createHash("sha256").update(String(index)).digest("hex")
    ).join("");
    expect(text.length + emptyWireSize).toBeLessThan(documentLimit);
    expect(encode(text)).toBeNull();
  });
});
