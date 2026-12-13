import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** A solid RGB PNG of the given size. */
export const png = (
  width: number,
  height: number,
  paddingBytes = 0
): Uint8Array<ArrayBuffer> => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8-bit depth, RGB, default compression, filter, and interlace.
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x80)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));

  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels)),
      // A private ancillary chunk lets a small image carry a large,
      // incompressible payload without requiring a large raster.
      ...(paddingBytes > 0 ? [chunk("paDd", randomBytes(paddingBytes))] : []),
      chunk("IEND", Buffer.alloc(0)),
    ])
  );
};

/** A one-pixel GIF for formats supported by only some profiles. */
export const gif = () =>
  new Uint8Array(
    Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64")
  );

/** The header a browser sends with a request from the page itself. */
export const sameOrigin = { "Sec-Fetch-Site": "same-origin" };

/** An API error: its status, a JSON body, and the code in it. */
export const readJSONError = async (response: Response) => ({
  body: (await response.json()) as unknown,
  contentType: response.headers.get("content-type"),
  status: response.status,
});
