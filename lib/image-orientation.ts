// Exif orientation is stored in the first TIFF directory. The offsets below
// are relative to the start of that TIFF header.
const readTiffOrientation = (data: DataView): number => {
  if (data.byteLength < 8) {
    return 1;
  }
  const byteOrder = data.getUint16(0);
  const littleEndian = byteOrder === 0x49_49;
  if (
    (!littleEndian && byteOrder !== 0x4d_4d) ||
    data.getUint16(2, littleEndian) !== 42
  ) {
    return 1;
  }

  const directory = data.getUint32(4, littleEndian);
  if (directory > data.byteLength - 2) {
    return 1;
  }
  const count = data.getUint16(directory, littleEndian);
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > data.byteLength) {
      break;
    }
    if (
      data.getUint16(entry, littleEndian) === 0x01_12 &&
      data.getUint16(entry + 2, littleEndian) === 3 &&
      data.getUint32(entry + 4, littleEndian) === 1
    ) {
      const orientation = data.getUint16(entry + 8, littleEndian);
      return orientation >= 1 && orientation <= 8 ? orientation : 1;
    }
  }
  return 1;
};

const readExifOrientation = (
  data: DataView,
  offset: number,
  length: number
): number => {
  // JPEG uses an Exif identifier before the TIFF header. WebP is also found
  // both with and without the identifier, while PNG uses a bare TIFF header.
  if (
    length >= 6 &&
    data.getUint32(offset) === 0x45_78_69_66 &&
    data.getUint16(offset + 4) === 0
  ) {
    return readTiffOrientation(
      new DataView(data.buffer, offset + 6, length - 6)
    );
  }
  return readTiffOrientation(new DataView(data.buffer, offset, length));
};

const readJpegOrientation = (data: DataView): number => {
  let offset = 2;
  while (offset + 4 <= data.byteLength && data.getUint8(offset) === 0xff) {
    const marker = data.getUint8(offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) {
      break;
    }
    const length = data.getUint16(offset + 2);
    const payload = offset + 4;
    const end = offset + 2 + length;
    if (length < 2 || end > data.byteLength) {
      break;
    }
    if (
      marker === 0xe1 &&
      length >= 8 &&
      data.getUint32(payload) === 0x45_78_69_66
    ) {
      return readExifOrientation(data, payload, length - 2);
    }
    offset = end;
  }
  return 1;
};

export const getImageOrientation = (bytes: ArrayBuffer): number => {
  if (bytes.byteLength < 12) {
    return 1;
  }
  const data = new DataView(bytes);
  if (data.getUint16(0) === 0xff_d8) {
    return readJpegOrientation(data);
  }
  const png = data.getBigUint64(0) === 0x89_50_4e_47_0d_0a_1a_0an;
  const webp =
    data.getUint32(0) === 0x52_49_46_46 && data.getUint32(8) === 0x57_45_42_50;
  if (!(png || webp)) {
    return 1;
  }

  for (let offset = png ? 8 : 12; offset + 8 <= data.byteLength;) {
    const length = data.getUint32(offset + (png ? 0 : 4), webp);
    const type = data.getUint32(offset + (png ? 4 : 0));
    const payload = offset + 8;
    const end = payload + length;
    if (end > data.byteLength) {
      break;
    }
    if (type === (png ? 0x65_58_49_66 : 0x45_58_49_46)) {
      return readExifOrientation(data, payload, length);
    }
    offset = end + (png ? 4 : length % 2);
  }
  return 1;
};
