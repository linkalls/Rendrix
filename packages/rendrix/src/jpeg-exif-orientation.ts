// CIPA EXIF Orientation (0x0112), a single unsigned SHORT in the primary
// TIFF directory. Never follow nested offsets, thumbnails, XMP or pointers.
export function exifOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const marker = tiff.readUInt16BE(0);
  if (marker !== 0x4949 && marker !== 0x4d4d) return 1;
  const u16 = (offset: number) => marker === 0x4949 ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const u32 = (offset: number) => marker === 0x4949 ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  if (u16(2) !== 42) return 1;
  const first = u32(4);
  if (first < 8 || first + 2 > tiff.length) return 1;
  const count = u16(first), end = first + 2 + count * 12;
  if (end + 4 > tiff.length) return 1;
  let orientation: number | undefined;
  for (let offset = first + 2; offset < end; offset += 12) {
    if (u16(offset) !== 0x0112) continue;
    if (orientation !== undefined || u16(offset + 2) !== 3 || u32(offset + 4) !== 1) return 1;
    orientation = u16(offset + 8);
  }
  return orientation !== undefined && orientation >= 1 && orientation <= 8 ? orientation : 1;
}

// Restrict orientation to the same first-scan 64 KiB metadata budget as native rendering.
export function jpegExifOrientation(bytes: Buffer): number {
  const end = Math.min(bytes.length, 64 * 1024);
  for (let cursor = 2; cursor < end && bytes[cursor++] === 0xff;) {
    while (cursor < end && bytes[cursor] === 0xff) cursor++;
    if (cursor + 3 > end) break;
    const marker = bytes[cursor++]!;
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.readUInt16BE(cursor);
    if (length < 2 || cursor + length > end) break;
    if (marker === 0xe1 && length >= 8 &&
        bytes.toString("latin1", cursor + 2, cursor + 8) === "Exif\0\0") {
      return exifOrientation(bytes.subarray(cursor + 8, cursor + length));
    }
    cursor += length;
  }
  return 1;
}
