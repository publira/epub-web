import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadQueue } from "./uploads";

interface SignedFile {
  id: string;
  name: string;
  size: number;
}

const projectKey = Buffer.alloc(32, 5).toString("base64");

const fakeStorage = (failedName?: string, encryption?: number) => {
  let renewedEncryption = encryption;
  const bodies: Blob[] = [];
  let active = 0;
  let peak = 0;
  let hold = false;
  const attempts = new Map<string, number>();
  const completed = new Set<string>();
  const putStarted = Promise.withResolvers<undefined>();
  const fetcher = vi.fn<typeof fetch>((path, options) => {
    const body = JSON.parse(String(options?.body)) as {
      files?: SignedFile[];
      assets?: string[];
      project: string;
    };
    switch (path) {
      case "/api/v1/uploads": {
        return Promise.resolve(
          Response.json(
            body.files?.map((file) => ({
              encryption,
              id: file.id,
              url: file.id,
            }))
          )
        );
      }
      case "/api/v1/uploads/renew": {
        return Promise.resolve(
          Response.json(
            body.assets?.map((id) => ({
              encryption: renewedEncryption,
              id,
              url: id,
            }))
          )
        );
      }
      case "/api/v1/uploads/key": {
        return Promise.resolve(Response.json({ key: projectKey, version: 1 }));
      }
      case "/api/v1/uploads/confirm": {
        return Promise.resolve(
          Response.json(body.assets?.filter((id) => completed.has(id)))
        );
      }
      case "/api/v1/uploads/discard": {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      default: {
        throw new Error("Unexpected request.");
      }
    }
  });

  class FakeXHR extends EventTarget {
    readonly upload = new EventTarget();
    private id = "";
    private aborted = false;

    open(_method: string, url: string) {
      this.id = url;
    }

    abort() {
      this.aborted = true;
      active -= 1;
      this.dispatchEvent(new Event("loadend"));
    }

    send(file: File) {
      bodies.push(file);
      active += 1;
      peak = Math.max(peak, active);
      const count = (attempts.get(file.name) ?? 0) + 1;
      attempts.set(file.name, count);
      putStarted.resolve(undefined);
      if (hold) {
        return;
      }
      queueMicrotask(() => {
        if (this.aborted) {
          return;
        }
        active -= 1;
        const failed = failedName === "*" || file.name === failedName;
        if (!failed || count > 1) {
          completed.add(this.id);
        }
        this.dispatchEvent(new Event("loadend"));
      });
    }
  }

  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("XMLHttpRequest", FakeXHR);

  return {
    attempts,
    bodies,
    fetcher,
    renewWithoutEncryption: () => {
      renewedEncryption = undefined;
    },
    holdPuts: () => {
      hold = true;
    },
    peak: () => peak,
    putStarted: putStarted.promise,
  };
};

const prepare = (file: File) => Promise.resolve(file);

describe(UploadQueue, () => {
  afterEach(() => vi.unstubAllGlobals());

  it("batches grants, bounds PUT concurrency and retries only failed files", async () => {
    const storage = fakeStorage("retry.png");
    const queue = new UploadQueue("build");
    const files = [
      ...Array.from({ length: 8 }, (_, i) => new File(["image"], `${i}.png`)),
      new File(["image"], "retry.png"),
    ];
    queue.sync(files, prepare);

    await expect(queue.ready()).rejects.toMatchObject({
      code: "upload_incomplete",
    });
    expect({
      peak: storage.peak(),
      signs: storage.fetcher.mock.calls.filter(
        ([path]) => path === "/api/v1/uploads"
      ).length,
    }).toStrictEqual({ peak: 4, signs: 1 });

    const failed = queue
      .snapshot()
      .files.find(({ status }) => status === "failed");

    expect(failed).toMatchObject({
      error: { code: "upload_incomplete" },
      file: { name: "retry.png" },
    });

    queue.retry(failed?.id);
    const original = await queue.ready();

    expect({
      attempts: [
        storage.attempts.get("retry.png"),
        storage.attempts.get("0.png"),
      ],
      progress: queue.snapshot(),
    }).toMatchObject({
      attempts: [2, 1],
      progress: { complete: 9, failed: 0, percent: 100 },
    });

    queue.sync(files.toReversed(), prepare);
    const reordered = await queue.ready();

    expect(reordered).toStrictEqual({
      assets: original.assets.toReversed(),
      project: original.project,
    });
  });

  it("aborts replaced files and discards them before signing their replacements", async () => {
    const storage = fakeStorage();
    const queue = new UploadQueue("extract");
    storage.holdPuts();
    queue.sync([new File(["first"], "first.epub")], prepare);
    await storage.putStarted;
    queue.sync([new File(["second"], "second.epub")], prepare);
    await vi.waitFor(() => expect(storage.attempts.get("second.epub")).toBe(1));

    expect(storage.fetcher.mock.calls.map(([path]) => path)).toStrictEqual([
      "/api/v1/uploads",
      "/api/v1/uploads/discard",
      "/api/v1/uploads",
    ]);

    queue.reset();
    await vi.waitFor(() => expect(storage.fetcher).toHaveBeenCalledTimes(4));

    expect(queue.snapshot().count).toBe(0);
  });

  it("uploads envelopes instead of images and encrypts a retry again", async () => {
    // Envelopes have no name, so the first PUT of the pair fails.
    const storage = fakeStorage("*", 1);
    const queue = new UploadQueue("build");
    queue.sync([new File(["secret image"], "page.png")], prepare);

    await expect(queue.ready()).rejects.toMatchObject({
      code: "upload_incomplete",
    });

    queue.retry();
    const refs = await queue.ready();
    const sent = await Promise.all(
      storage.bodies.map(async (body) => Buffer.from(await body.arrayBuffer()))
    );

    expect({
      distinct: !sent[0].equals(sent[1]),
      keyRequests: storage.fetcher.mock.calls.filter(
        ([path]) => path === "/api/v1/uploads/key"
      ).length,
      plaintext: sent.some((body) => body.includes("secret")),
      refs: JSON.stringify([refs, queue.draftState()]).includes(projectKey),
      sizes: sent.map((body) => body.length),
    }).toStrictEqual({
      distinct: true,
      keyRequests: 1,
      plaintext: false,
      refs: false,
      sizes: [45, 45],
    });
  });

  it("never answers a grant that lost its encryption with a plain image", async () => {
    const storage = fakeStorage("*", 1);
    const queue = new UploadQueue("build");
    queue.sync([new File(["secret image"], "page.png")], prepare);

    await expect(queue.ready()).rejects.toMatchObject({
      code: "upload_incomplete",
    });

    storage.renewWithoutEncryption();
    queue.retry();

    await expect(queue.ready()).rejects.toMatchObject({
      code: "upload_incomplete",
    });
    expect(storage.bodies).toHaveLength(1);
  });
});
