import { inflateSync } from "node:zlib";

export const woff1Signature = 0x774f4646;
export const woff2Signature = 0x774f4632;

const padded = (bytes: number) => 4 * Math.ceil(bytes / 4);
function checksum(bytes: Buffer) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) sum = (sum + bytes.readUInt32BE(i)) >>> 0;
  return sum;
}

/** Decode a bounded WOFF 1.0 sfnt. Optional metadata is never decompressed. */
export function unpackWoff1(bytes: Buffer, cap: number) {
  // https://www.w3.org/TR/WOFF/#WOFFHeader
  const invalid = () => new Error("loadFont: invalid WOFF font");
  if (bytes.length < 44 || bytes.length > cap || bytes.readUInt32BE(0) !== woff1Signature ||
      bytes.readUInt32BE(8) !== bytes.length || bytes.readUInt16BE(14) !== 0) throw invalid();
  const flavor = bytes.readUInt32BE(4);
  if (flavor !== 0x00010000 && flavor !== 0x4f54544f) {
    throw new Error("loadFont: WOFF must contain a single TrueType or OpenType face");
  }
  const count = bytes.readUInt16BE(12);
  const directoryEnd = 44 + count * 20;
  const sfntSize = bytes.readUInt32BE(16);
  const tableStart = 12 + count * 16;
  if (sfntSize > cap) throw new Error("loadFont: unpacked WOFF font exceeds 32 MiB");
  if (count < 1 || count > 256 || directoryEnd > bytes.length || sfntSize < tableStart) throw invalid();

  const ranges: Array<{ offset: number; end: number }> = [];
  const addRange = (offset: number, length: number) => {
    if (offset % 4 || offset < directoryEnd || offset + length > bytes.length) throw invalid();
    if (length) ranges.push({ offset, end: offset + length });
  };
  const tables = [];
  let size = tableStart;
  let lastTag = -1;
  for (let i = 44; i < directoryEnd; i += 20) {
    const tag = bytes.readUInt32BE(i);
    const offset = bytes.readUInt32BE(i + 4);
    const compressed = bytes.readUInt32BE(i + 8);
    const original = bytes.readUInt32BE(i + 12);
    if (tag <= lastTag || compressed > original || (original > 0 && compressed === 0)) throw invalid();
    lastTag = tag;
    const end = offset + padded(compressed);
    addRange(offset, padded(compressed));
    if (bytes.subarray(offset + compressed, end).some(byte => byte !== 0)) throw invalid();
    tables.push({ tag, offset, compressed, original, checksum: bytes.readUInt32BE(i + 16) });
    size += padded(original);
    if (size > sfntSize) throw invalid();
  }
  const meta = bytes.readUInt32BE(24);
  const metaLength = bytes.readUInt32BE(28);
  const metaOriginal = bytes.readUInt32BE(32);
  const privateOffset = bytes.readUInt32BE(36);
  const privateLength = bytes.readUInt32BE(40);
  if (Boolean(meta) !== Boolean(metaLength) || Boolean(meta) !== Boolean(metaOriginal) ||
      Boolean(privateOffset) !== Boolean(privateLength)) throw invalid();
  if (meta) addRange(meta, metaLength);
  if (privateOffset) addRange(privateOffset, privateLength);
  ranges.sort((a, b) => a.offset - b.offset);
  if (size !== sfntSize || ranges.some((range, i) => i > 0 && range.offset < ranges[i - 1]!.end)) throw invalid();

  const output = Buffer.alloc(size);
  output.writeUInt32BE(flavor, 0);
  output.writeUInt16BE(count, 4);
  const log = Math.floor(Math.log2(count));
  const searchRange = (2 ** log) * 16;
  output.writeUInt16BE(searchRange, 6);
  output.writeUInt16BE(log, 8);
  output.writeUInt16BE(count * 16 - searchRange, 10);
  let position = tableStart;
  let head = -1;
  // Preserve physical table order (and keep the sfnt directory sorted by tag).
  for (const { table: t, index } of tables.map((table, index) => ({ table, index }))
    .sort((a, b) => a.table.offset - b.table.offset)) {
    const stored = bytes.subarray(t.offset, t.offset + t.compressed);
    let raw = stored;
    if (t.compressed < t.original) {
      try { raw = inflateSync(stored, { maxOutputLength: t.original }); }
      catch { throw invalid(); }
    }
    if (raw.length !== t.original) throw invalid();
    const end = position + padded(t.original);
    raw.copy(output, position);
    if (t.tag === 0x68656164) { // head: zero the adjustment when checksumming the font.
      if (t.original < 54) throw invalid();
      head = position + 8;
      output.writeUInt32BE(0, head);
    }
    if (checksum(output.subarray(position, end)) !== t.checksum) throw invalid();
    const row = 12 + index * 16;
    output.writeUInt32BE(t.tag, row);
    output.writeUInt32BE(t.checksum, row + 4);
    output.writeUInt32BE(position, row + 8);
    output.writeUInt32BE(t.original, row + 12);
    position = end;
  }
  if (head < 0) throw invalid();
  output.writeUInt32BE((0xb1b0afba - checksum(output)) >>> 0, head);
  return output;
}
