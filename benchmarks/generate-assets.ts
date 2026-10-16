// Deterministic PNGs, generated with Bun only; same bytes for both engines.
import { mkdir } from "node:fs/promises";
import { deflateSync } from "node:zlib";
export async function generateAssets(root: string) {
  await mkdir(root, { recursive: true });
  function chunk(kind: string, bytes: Uint8Array) {
    const data = Buffer.concat([Buffer.from(kind), bytes]);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, data, checksum]);
  }
  for (let i = 0; i < 4; i++) {
    const width = 512, height = 512;
    const pixels = Buffer.alloc(height * (width * 3 + 1));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      pixels[offset] = (x + y + i * 50) % 256;
      pixels[offset + 1] = (y * 3 + i * 70) % 256;
      pixels[offset + 2] = (x ^ y ^ i * 37) % 256;
    }
    const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
    header[8] = 8; header[9] = 2;
    await Bun.write(`${root}/photo-${i}.png`, Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
      chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", new Uint8Array())]));
  }
}
