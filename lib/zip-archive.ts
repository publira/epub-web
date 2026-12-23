/**
 * Reads ZIP archives a visitor selected. It takes the entries from the central
 * directory and one file at a time from the Blob, so an archive is never held
 * in memory as a whole and a file never expands past its declared size.
 */

export type ZipErrorCode =
  | "encrypted"
  | "malformed"
  | "tooManyFiles"
  | "unsupported";

export class ZipError extends Error {
  code: ZipErrorCode;

  constructor(code: ZipErrorCode, options?: ErrorOptions) {
    super(`ZIP archive: ${code}`, options);
    this.name = "ZipError";
    this.code = code;
  }
}

export interface ZipEntry {
  compressedSize: number;
  crc32: number;
  /** False for directories, symbolic links, and other special files. */
  isFile: boolean;
  /** Marked as hidden or as a system file by the system that wrote it. */
  isHidden: boolean;
  /** Milliseconds since the epoch, or null without a valid date. */
  lastModified: number | null;
  method: number;
  /** The path as stored, with forward slashes. */
  name: string;
  /** Where the local header starts in the archive. */
  offset: number;
  size: number;
}

const signatures = {
  directoryEntry: 0x02_01_4b_50,
  end: 0x06_05_4b_50,
  localHeader: 0x04_03_4b_50,
  zip64End: 0x06_06_4b_50,
  zip64Locator: 0x07_06_4b_50,
};
const endSize = 22;
const zip64EndSize = 56;
const zip64LocatorSize = 20;
const directoryEntrySize = 46;
const localHeaderSize = 30;
const max16 = 0xff_ff;
const max32 = 0xff_ff_ff_ff;
const maxDirectoryBytes = 16 * 1024 * 1024;

// Traditional and strong encryption, and an encrypted central directory.
const encryptedFlags = 0x20_41;
const utf8Flag = 0x08_00;

const stored = 0;
const deflated = 8;

const malformed = (cause?: unknown) => new ZipError("malformed", { cause });

const readView = async (archive: Blob, start: number, length: number) => {
  if (start < 0 || length < 0 || start + length > archive.size) {
    throw malformed();
  }
  return new DataView(await archive.slice(start, start + length).arrayBuffer());
};

// Values past the safe integers are past the end of the archive as well.
const readUint64 = (view: DataView, offset: number) =>
  Number(view.getBigUint64(offset, true));

interface Directory {
  count: number;
  offset: number;
  size: number;
  /** Bytes in front of the archive, which its offsets do not count. */
  start: number;
}

const readZip64End = async (archive: Blob, end: number) => {
  if (end < zip64LocatorSize) {
    return null;
  }
  const locator = await readView(
    archive,
    end - zip64LocatorSize,
    zip64LocatorSize
  );
  if (locator.getUint32(0, true) !== signatures.zip64Locator) {
    return null;
  }
  const position = readUint64(locator, 8);
  const view = await readView(archive, position, zip64EndSize);
  if (view.getUint32(0, true) !== signatures.zip64End) {
    throw malformed();
  }
  return {
    count: readUint64(view, 32),
    end: position,
    offset: readUint64(view, 48),
    size: readUint64(view, 40),
  };
};

const readDirectory = async (archive: Blob): Promise<Directory> => {
  const tailLength = Math.min(archive.size, endSize + max16);
  const tailStart = archive.size - tailLength;
  const tail = await readView(archive, tailStart, tailLength);
  let position = tailLength - endSize;
  while (
    position >= 0 &&
    !(
      tail.getUint32(position, true) === signatures.end &&
      position + endSize + tail.getUint16(position + 20, true) <= tailLength
    )
  ) {
    position -= 1;
  }
  if (position < 0) {
    throw malformed();
  }

  let end = tailStart + position;
  let count = tail.getUint16(position + 10, true);
  let size = tail.getUint32(position + 12, true);
  let offset = tail.getUint32(position + 16, true);
  if (count === max16 || size === max32 || offset === max32) {
    const zip64 = await readZip64End(archive, end);
    if (zip64) {
      ({ count, end, offset, size } = zip64);
    }
  }
  const start = end - size - offset;
  if (!(start >= 0)) {
    throw malformed();
  }
  return { count, offset, size, start };
};

const decodeName = (bytes: Uint8Array<ArrayBuffer>, isUTF8: boolean) => {
  // Archivers on Japanese Windows store Shift_JIS without saying so, and some
  // others store UTF-8 without setting its flag.
  for (const encoding of isUTF8 ? ["utf-8"] : ["utf-8", "shift_jis"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // Try the next encoding.
    }
  }
  return new TextDecoder("windows-1252").decode(bytes);
};

const readDate = (date: number, time: number) => {
  const month = Math.floor(date / 32) % 16;
  const day = date % 32;
  if (month < 1 || month > 12 || day < 1) {
    return null;
  }
  return new Date(
    1980 + Math.floor(date / 512),
    month - 1,
    day,
    Math.floor(time / 2048),
    Math.floor(time / 32) % 64,
    (time % 32) * 2
  ).getTime();
};

/** Replaces the sizes and the offset that only the ZIP64 field can hold. */
const applyZip64 = (
  extra: DataView,
  entry: Pick<ZipEntry, "compressedSize" | "offset" | "size">
) => {
  const missing = (["size", "compressedSize", "offset"] as const).filter(
    (key) => entry[key] === max32
  );
  let position = 0;
  while (missing.length > 0 && position + 4 <= extra.byteLength) {
    const id = extra.getUint16(position, true);
    const length = extra.getUint16(position + 2, true);
    position += 4;
    if (id === 1) {
      if (length < missing.length * 8 || position + length > extra.byteLength) {
        throw malformed();
      }
      for (const [index, key] of missing.entries()) {
        entry[key] = readUint64(extra, position + index * 8);
      }
      return;
    }
    position += length;
  }
};

const isRegularFile = (host: number, attributes: number, name: string) => {
  // Unix and macOS keep the file type in the upper half.
  const type = host === 3 || host === 19 ? Math.floor(attributes / 2 ** 28) : 0;
  return !name.endsWith("/") && (type === 0 || type === 8);
};

const isMarkedHidden = (host: number, attributes: number) =>
  // FAT, NTFS, and VFAT keep the hidden and system attributes in two bits.
  (host === 0 || host === 10 || host === 14) &&
  Math.floor(attributes / 2) % 4 !== 0;

const has = (flags: number, mask: number) =>
  // oxlint-disable-next-line eslint/no-bitwise -- ZIP headers hold bit flags
  (flags & mask) !== 0;

/** Lists the entries of an archive in the order of its central directory. */
export const readZipEntries = async (
  archive: Blob,
  maxEntries: number
): Promise<ZipEntry[]> => {
  const directory = await readDirectory(archive);
  if (directory.count > maxEntries || directory.size > maxDirectoryBytes) {
    throw new ZipError("tooManyFiles");
  }
  const directoryStart = directory.start + directory.offset;
  const view = await readView(archive, directoryStart, directory.size);
  const entries: ZipEntry[] = [];
  let compressedTotal = 0;
  let position = 0;
  for (let index = 0; index < directory.count; index += 1) {
    if (
      position + directoryEntrySize > view.byteLength ||
      view.getUint32(position, true) !== signatures.directoryEntry
    ) {
      throw malformed();
    }
    const host = view.getUint8(position + 5);
    const flags = view.getUint16(position + 8, true);
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    const attributes = view.getUint32(position + 38, true);
    const nameStart = position + directoryEntrySize;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > view.byteLength) {
      throw malformed();
    }
    if (has(flags, encryptedFlags)) {
      throw new ZipError("encrypted");
    }

    const name = decodeName(
      new Uint8Array(view.buffer, nameStart, nameLength),
      has(flags, utf8Flag)
    ).replaceAll("\\", "/");
    const entry: ZipEntry = {
      compressedSize: view.getUint32(position + 20, true),
      crc32: view.getUint32(position + 16, true),
      isFile: isRegularFile(host, attributes, name),
      isHidden: isMarkedHidden(host, attributes),
      lastModified: readDate(
        view.getUint16(position + 14, true),
        view.getUint16(position + 12, true)
      ),
      method: view.getUint16(position + 10, true),
      name,
      offset: view.getUint32(position + 42, true),
      size: view.getUint32(position + 24, true),
    };
    applyZip64(new DataView(view.buffer, extraStart, extraLength), entry);
    entry.offset += directory.start;
    compressedTotal += entry.compressedSize;
    // Entries that share their data are how a small archive expands to an
    // enormous size without a suspicious ratio in any one of them.
    if (compressedTotal > directoryStart) {
      throw malformed();
    }
    entries.push(entry);
    position = next;
  }
  if (position !== view.byteLength) {
    throw malformed();
  }
  return entries;
};

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  /* oxlint-disable eslint/no-bitwise -- CRC-32 is defined on bits */
  for (let bit = 0; bit < 8; bit += 1) {
    crc = crc & 1 ? (crc >>> 1) ^ 0xed_b8_83_20 : crc >>> 1;
  }
  /* oxlint-enable eslint/no-bitwise */
  return crc;
});

const updateCRC32 = (previous: number, bytes: Uint8Array) => {
  let crc = previous;
  for (const byte of bytes) {
    // oxlint-disable-next-line eslint/no-bitwise -- CRC-32 is defined on bits
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return crc;
};

/** Reads one file, which has to match its declared size and checksum. */
export const readZipEntry = async (
  archive: Blob,
  entry: ZipEntry,
  signal: AbortSignal
): Promise<Uint8Array<ArrayBuffer>[]> => {
  if (entry.method !== stored && entry.method !== deflated) {
    throw new ZipError("unsupported");
  }
  const header = await readView(archive, entry.offset, localHeaderSize);
  if (header.getUint32(0, true) !== signatures.localHeader) {
    throw malformed();
  }
  const start =
    entry.offset +
    localHeaderSize +
    header.getUint16(26, true) +
    header.getUint16(28, true);
  const end = start + entry.compressedSize;
  if (end > archive.size) {
    throw malformed();
  }

  const source = archive.slice(start, end).stream();
  const reader = (
    entry.method === stored
      ? source
      : source.pipeThrough(new DecompressionStream("deflate-raw"))
  ).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  let crc = -1;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > entry.size) {
        throw malformed();
      }
      crc = updateCRC32(crc, value);
      chunks.push(value);
    }
  } catch (error) {
    // Stops reading and expanding what is left. The stream may have failed.
    await reader.cancel().catch(() => null);
    // A corrupt stream is a TypeError, and an unreadable file a DOMException.
    throw error instanceof TypeError ? malformed(error) : error;
  }
  // oxlint-disable-next-line eslint/no-bitwise -- CRC-32 is defined on bits
  if (size !== entry.size || (crc ^ -1) >>> 0 !== entry.crc32) {
    throw malformed();
  }
  return chunks;
};
