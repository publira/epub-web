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
const encode = (value: string, keepalive: boolean) =>
  encodeEditorDraft(
    status,
    makeDocument(value),
    { id: writeId, keepalive },
    supersedes
  );
const emptyWireSize = JSON.stringify({
  ...status,
  document: makeDocument(""),
  supersedes,
  writeId,
}).length;
const keepaliveLimit = 60 * 1024;
const documentLimit = 192 * 1024;

describe(encodeEditorDraft, () => {
  it.each([
    { keepalive: false, label: "an ordinary" },
    { keepalive: true, label: "a keepalive" },
  ])("compresses $label save above 60 KiB", async ({ keepalive }) => {
    const remaining = keepaliveLimit - emptyWireSize;
    const text =
      "é".repeat(Math.floor(remaining / 2)) + "a".repeat(remaining % 2);
    const plain = encode(text, keepalive);

    expect(plain?.compressed).toBeUndefined();

    const plainBytes = await new Response(plain?.body).bytes();

    expect(plainBytes.byteLength).toBe(keepaliveLimit);

    const larger = `${text}a`;
    const zipped = encode(larger, keepalive);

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

  it.each([
    { keepalive: false, label: "an ordinary" },
    { keepalive: true, label: "a keepalive" },
  ])(
    "accepts $label save at the exact document limit and rejects one byte above it",
    ({ keepalive }) => {
      const text = "a".repeat(documentLimit - emptyWireSize);

      expect(encode(text, keepalive)?.compressed).toBeTruthy();
      expect(encode(`${text}a`, keepalive)).toBeNull();
    }
  );

  it("applies the keepalive limit after gzip only to keepalive saves", async () => {
    const text = Array.from({ length: 2048 }, (_, index) =>
      createHash("sha256").update(String(index)).digest("hex")
    ).join("");

    expect(text.length + emptyWireSize).toBeLessThan(documentLimit);
    expect(encode(text, true)).toBeNull();

    const ordinary = encode(text, false);

    expect(ordinary?.compressed).toBeTruthy();

    const body = await new Response(ordinary?.body).bytes();

    expect(body.byteLength).toBeGreaterThan(keepaliveLimit);
    expect(
      JSON.parse(new TextDecoder().decode(gunzipSync(body)))
    ).toMatchObject({ document: makeDocument(text) });
  });
});
