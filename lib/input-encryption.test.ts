import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  encryptInput,
  forgetProjectKey,
  getProjectKey,
  readStoredImage,
} from "./input-encryption";
import type { StoredImage } from "./uploads";

interface KnownAnswer {
  asset: string;
  envelope: string;
  key: string;
  nonce: string;
  plaintext: string;
  project: string;
}

const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));
const read = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

// The Go tests open the same envelope.
const known = JSON.parse(
  await readFile(
    new URL("../internal/upload/testdata/envelope.json", import.meta.url),
    "utf-8"
  )
) as KnownAnswer;
const identity = { id: known.asset, project: known.project };
const image: StoredImage = {
  ...identity,
  encrypted: true,
  input: true,
  lastModified: 1,
  name: "page.png",
  size: bytes(known.plaintext).length,
  type: "image/png",
  url: "/stored",
};

const fetcher = vi.fn<typeof fetch>();

const serveObject = (body: Uint8Array<ArrayBuffer>) => {
  fetcher.mockImplementation((path) =>
    Promise.resolve(
      path === "/api/v1/uploads/key"
        ? Response.json({ key: known.key, version: 1 })
        : new Response(body)
    )
  );
};

const open = (source = image) =>
  readStoredImage(source, new AbortController().signal);

describe("Build image encryption", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetcher);
    serveObject(bytes(known.envelope));
  });

  afterEach(() => {
    forgetProjectKey(known.project);
    fetcher.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("writes and opens the envelope that the server uses", async () => {
    vi.spyOn(crypto, "getRandomValues").mockImplementationOnce((nonce) => {
      (nonce as unknown as Uint8Array).set(bytes(known.nonce));
      return nonce;
    });
    const envelope = await encryptInput(
      new Blob([bytes(known.plaintext)]),
      identity,
      1
    );
    const opened = await open();

    expect({
      envelope: await read(envelope),
      opened: await read(opened),
      type: opened.type,
    }).toStrictEqual({
      envelope: bytes(known.envelope),
      opened: bytes(known.plaintext),
      type: "image/png",
    });
  });

  it("uses a fresh nonce each time and requests a project key once", async () => {
    const file = new Blob(["same image"]);
    const [first, second] = await Promise.all([
      encryptInput(file, identity, 1),
      encryptInput(file, identity, 1),
    ]);
    const [a, b] = await Promise.all([read(first), read(second)]);

    expect(a.slice(5, 17)).not.toStrictEqual(b.slice(5, 17));
    expect(fetcher).toHaveBeenCalledOnce();

    const key = await getProjectKey(known.project);

    expect(key.extractable).toBeFalsy();
  });

  it.each([
    { change: 0, label: "magic" },
    { change: 4, label: "version" },
    { change: 5, label: "nonce" },
    { change: 17, label: "ciphertext" },
    { change: -1, label: "tag" },
  ])("rejects a changed $label", async ({ change }) => {
    const envelope = bytes(known.envelope);
    const index = change < 0 ? envelope.length + change : change;
    envelope[index] = (envelope[index] + 1) % 256;
    serveObject(envelope);

    await expect(open()).rejects.toThrow(/./u);
  });

  it.each([0, 10, 17, 32])("rejects an envelope cut to %i bytes", async (n) => {
    serveObject(bytes(known.envelope).slice(0, n));

    await expect(open()).rejects.toThrow(/./u);
  });

  it("rejects an envelope made for another asset", async () => {
    await expect(
      open({ ...image, id: "2f89c236-65e0-4548-80cf-318f0a865158" })
    ).rejects.toThrow(/./u);
  });

  it("does not encrypt for an unknown envelope version", async () => {
    await expect(
      encryptInput(new Blob(["image"]), identity, 2)
    ).rejects.toMatchObject({ code: "upload_unavailable" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("requests the key again after a failure", async () => {
    fetcher.mockResolvedValueOnce(
      Response.json(
        { code: "upload_key_unavailable", message: "Unavailable" },
        { status: 503 }
      )
    );

    await expect(getProjectKey(known.project)).rejects.toMatchObject({
      code: "upload_key_unavailable",
    });
    await expect(getProjectKey(known.project)).resolves.toBeDefined();
  });

  it("returns an image that was stored without encryption as it is", async () => {
    const { encrypted: _encrypted, ...plain } = image;
    serveObject(bytes(known.plaintext));

    await expect(open(plain).then(read)).resolves.toStrictEqual(
      bytes(known.plaintext)
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
