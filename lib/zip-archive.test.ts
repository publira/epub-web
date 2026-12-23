import { zipSync } from "fflate";
import type { ZipOptions } from "fflate";
import { describe, expect, it } from "vitest";

import { readZipEntries, readZipEntry } from "./zip-archive";
import type { ZipEntry } from "./zip-archive";

const { signal } = new AbortController();
const encode = (text: string) => new TextEncoder().encode(text);

const createZip = (
  files: Record<string, string>,
  options?: ZipOptions
): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    zipSync(
      Object.fromEntries(
        Object.entries(files).map(([name, text]) => [name, encode(text)])
      ),
      options
    )
  );

/** The offsets of the end record and of the first central directory entry. */
const locate = (zip: Uint8Array<ArrayBuffer>) => {
  const view = new DataView(zip.buffer);
  const end = zip.byteLength - 22;
  return { directory: view.getUint32(end + 16, true), end, view };
};

const readAll = async (archive: Blob, entry: ZipEntry) =>
  await new Blob(await readZipEntry(archive, entry, signal)).text();

const readFirst = async (zip: Uint8Array<ArrayBuffer>) => {
  const archive = new Blob([zip]);
  const [entry] = await readZipEntries(archive, 10);
  return await readAll(archive, entry);
};

/** One stored file whose sizes and offsets are only in ZIP64 records. */
const createZip64 = () => {
  const { directory, view, end } = locate(
    createZip({ "a.png": "zip64" }, { level: 0 })
  );
  const bytes = new Uint8Array(view.buffer);
  const entry = new Uint8Array(bytes.slice(directory, end));
  const extra = new DataView(new ArrayBuffer(28));
  extra.setUint16(0, 1, true);
  extra.setUint16(2, 24, true);
  extra.setBigUint64(4, 5n, true);
  extra.setBigUint64(12, 5n, true);
  const entryView = new DataView(entry.buffer);
  for (const field of [20, 24, 42]) {
    entryView.setUint32(field, 0xff_ff_ff_ff, true);
  }
  entryView.setUint16(30, 28, true);

  const zip64End = new DataView(new ArrayBuffer(56));
  zip64End.setUint32(0, 0x06_06_4b_50, true);
  zip64End.setBigUint64(24, 1n, true);
  zip64End.setBigUint64(32, 1n, true);
  zip64End.setBigUint64(40, BigInt(entry.byteLength + 28), true);
  zip64End.setBigUint64(48, BigInt(directory), true);
  const locator = new DataView(new ArrayBuffer(20));
  locator.setUint32(0, 0x07_06_4b_50, true);
  locator.setBigUint64(8, BigInt(directory + entry.byteLength + 28), true);
  const endRecord = new DataView(new ArrayBuffer(22));
  endRecord.setUint32(0, 0x06_05_4b_50, true);
  endRecord.setUint16(10, 0xff_ff, true);
  endRecord.setUint32(12, 0xff_ff_ff_ff, true);
  endRecord.setUint32(16, 0xff_ff_ff_ff, true);

  return new Blob([
    bytes.slice(0, directory),
    entry,
    extra,
    zip64End,
    locator,
    endRecord,
  ]);
};

describe(readZipEntries, () => {
  it("lists files and directories with their details", async () => {
    const mtime = new Date(2024, 4, 6, 7, 8, 10);
    const zip = createZip({ "book/": "", "book/1.png": "one" }, { mtime });

    const entries = await readZipEntries(new Blob([zip]), 2);

    expect(
      entries.map(({ isFile, isHidden, lastModified, name, size }) => ({
        isFile,
        isHidden,
        lastModified,
        name,
        size,
      }))
    ).toStrictEqual([
      {
        isFile: false,
        isHidden: false,
        lastModified: mtime.getTime(),
        name: "book/",
        size: 0,
      },
      {
        isFile: true,
        isHidden: false,
        lastModified: mtime.getTime(),
        name: "book/1.png",
        size: 3,
      },
    ]);
  });

  it("tells symbolic links and hidden files from ordinary ones", async () => {
    const zip = zipSync({
      "hidden.png": [encode("1"), { attrs: 0x02, os: 0 }],
      "link.png": [encode("2"), { attrs: 0o12_0777 * 2 ** 16, os: 3 }],
      "page.png": [encode("3"), { attrs: 0o10_0644 * 2 ** 16, os: 3 }],
    });

    const entries = await readZipEntries(new Blob([new Uint8Array(zip)]), 3);

    expect(
      entries.map(({ isFile, isHidden, name }) => [name, isFile, isHidden])
    ).toStrictEqual([
      ["hidden.png", true, true],
      ["link.png", false, false],
      ["page.png", true, false],
    ]);
  });

  it.each([
    { bytes: [0x95, 0x5c], encoding: "Shift_JIS", name: "表" },
    { bytes: [0xe8, 0xa1, 0xa8], encoding: "utf-8", name: "表" },
    { bytes: [0xe9, 0x2e], encoding: "Windows-1252", name: "é." },
    { bytes: [0x61, 0x5c, 0x62], encoding: "a backslash", name: "a/b" },
  ])("reads an unmarked name in $encoding", async ({ bytes, name }) => {
    const placeholder = "x".repeat(bytes.length);
    const zip = createZip({ [placeholder]: "" });
    zip.set(bytes, locate(zip).directory + 46);

    const [entry] = await readZipEntries(new Blob([zip]), 1);

    expect(entry.name).toBe(name);
  });

  it("reads ZIP64 records", async () => {
    const archive = createZip64();
    const [entry] = await readZipEntries(archive, 1);

    expect(entry).toMatchObject({ compressedSize: 5, offset: 0, size: 5 });
    await expect(readAll(archive, entry)).resolves.toBe("zip64");
  });

  it("reads an archive behind other data", async () => {
    const archive = new Blob(["prefix", createZip({ "a.png": "page" })]);
    const [entry] = await readZipEntries(archive, 1);

    await expect(readAll(archive, entry)).resolves.toBe("page");
  });

  it("rejects an encrypted archive", async () => {
    const zip = createZip({ "a.png": "secret" });
    const { directory, view } = locate(zip);
    view.setUint16(directory + 8, 1, true);

    await expect(readZipEntries(new Blob([zip]), 1)).rejects.toMatchObject({
      code: "encrypted",
    });
  });

  it("rejects more entries than allowed", async () => {
    const zip = createZip({ "a.png": "a", "b.png": "b" });

    await expect(readZipEntries(new Blob([zip]), 1)).rejects.toMatchObject({
      code: "tooManyFiles",
    });
  });

  it.each([
    { corrupt: () => new Uint8Array(), label: "an empty file" },
    { corrupt: () => encode("not an archive at all"), label: "another file" },
    {
      corrupt: (zip: Uint8Array<ArrayBuffer>) => zip.slice(0, -30),
      label: "a truncated archive",
    },
    {
      corrupt: (zip: Uint8Array<ArrayBuffer>) => {
        const { directory, view } = locate(zip);
        view.setUint32(directory, 0, true);
        return zip;
      },
      label: "a damaged directory",
    },
    {
      corrupt: (zip: Uint8Array<ArrayBuffer>) => {
        const { end, view } = locate(zip);
        view.setUint16(end + 10, 1, true);
        return zip;
      },
      label: "a directory with more entries than it counts",
    },
    {
      corrupt: (zip: Uint8Array<ArrayBuffer>) => {
        const { directory, view } = locate(zip);
        view.setUint32(directory + 20, zip.byteLength, true);
        return zip;
      },
      label: "entries that share their data",
    },
  ])("rejects $label", async ({ corrupt }) => {
    const zip = corrupt(createZip({ "a.png": "a", "b.png": "b" }));

    await expect(readZipEntries(new Blob([zip]), 10)).rejects.toMatchObject({
      code: "malformed",
    });
  });
});

describe(readZipEntry, () => {
  it.each([0, 9] as const)("reads a file at level %i", async (level) => {
    const text = "page ".repeat(50_000);

    await expect(
      readFirst(createZip({ "a.png": text }, { level }))
    ).resolves.toBe(text);
  });

  it("stops at the declared size of a file that expands further", async () => {
    const zip = createZip({ "a.png": "0".repeat(50_000_000) });
    const { directory, view } = locate(zip);
    view.setUint32(directory + 24, 10, true);

    await expect(readFirst(zip)).rejects.toMatchObject({ code: "malformed" });
  });

  it("rejects a file shorter than its declared size", async () => {
    const zip = createZip({ "a.png": "page" });
    const { directory, view } = locate(zip);
    view.setUint32(directory + 24, 10, true);

    await expect(readFirst(zip)).rejects.toMatchObject({ code: "malformed" });
  });

  it.each([
    { field: 10, label: "an unknown compression method", value: 14 },
    { field: 16, label: "a wrong checksum", value: 1 },
    { field: 42, label: "a wrong offset", value: 1 },
  ])("rejects $label", async ({ field, value }) => {
    const zip = createZip({ "a.png": "page" });
    const { directory, view } = locate(zip);
    view.setUint16(directory + field, value, true);

    await expect(readFirst(zip)).rejects.toMatchObject({
      code: field === 10 ? "unsupported" : "malformed",
    });
  });

  it("rejects corrupt compressed data", async () => {
    const zip = createZip({ "a.png": "page ".repeat(1000) });
    zip.fill(0xff, 35, 45);

    await expect(readFirst(zip)).rejects.toMatchObject({ code: "malformed" });
  });

  it("stops when aborted", async () => {
    const archive = new Blob([createZip({ "a.png": "page" })]);
    const [entry] = await readZipEntries(archive, 1);

    await expect(
      readZipEntry(archive, entry, AbortSignal.abort())
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
