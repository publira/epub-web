import { describe, expect, it } from "vitest";

import { getImageOrientation } from "./image-orientation";

const exifIdentifier = [0x45, 0x78, 0x69, 0x66, 0, 0];
// Big-endian TIFF with one SHORT orientation entry set to 6.
const tiff = [
  0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0,
  0, 0, 0, 0,
];
const jpeg = [
  0xff,
  0xd8,
  0xff,
  0xe1,
  0,
  2 + exifIdentifier.length + tiff.length,
  ...exifIdentifier,
  ...tiff,
];
const png = [
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0,
  0,
  0,
  tiff.length,
  0x65,
  0x58,
  0x49,
  0x66,
  ...tiff,
  0,
  0,
  0,
  0,
];
const webp = [
  0x52,
  0x49,
  0x46,
  0x46,
  12 + tiff.length,
  0,
  0,
  0,
  0x57,
  0x45,
  0x42,
  0x50,
  0x45,
  0x58,
  0x49,
  0x46,
  tiff.length,
  0,
  0,
  0,
  ...tiff,
];

describe(getImageOrientation, () => {
  it.each([
    ["JPEG", jpeg],
    ["PNG", png],
    ["WebP", webp],
  ])("reads the orientation from %s EXIF metadata", (_format, bytes) => {
    expect(getImageOrientation(Uint8Array.from(bytes).buffer)).toBe(6);
  });

  it("uses the default orientation for a truncated EXIF segment", () => {
    expect(getImageOrientation(Uint8Array.from(jpeg.slice(0, -1)).buffer)).toBe(
      1
    );
  });
});
