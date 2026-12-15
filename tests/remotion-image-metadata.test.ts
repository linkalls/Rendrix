import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { decodeStillAvif } from "../packages/rendrix/src/remotion-avif";
import { createLocalStillImageAdapter } from "../packages/rendrix/src/remotion-still-image";
import { probeLocalImageDimensions } from "../packages/rendrix/src/remotion-image-metadata";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABIAAAAMCAIAAADgcHrrAAAAGElEQVR4nGPkqrjDQDpgIkPPqLZRbUQBAKR7AXaT66rEAAAAAElFTkSuQmCC", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAOABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAvUOAA//2Q==", "base64");
const webp = Buffer.from("UklGRkYAAABXRUJQVlA4IDoAAABQAwCdASoYABAAPm0skkWkIqGYBABABsSgB2APwA/AABEQAAD+7CZf//qC0NfL8aL//6MG/yi+WMAA", "base64");
const progressiveJpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgALCAAPABsBAREA/8QAFgABAQEAAAAAAAAAAAAAAAAABQQD/9oACAEBAAAAATlZTtlZTv/EABkQAQACAwAAAAAAAAAAAAAAAAMAEwIEFf/aAAgBAQABBQIjtXnx9WnCElS9CPtXYT//xAAdEAABAgcAAAAAAAAAAAAAAAARABIBAhAhMTOi/9oACAEBAAY/AoSEFbeU55uMUhOCFq6TWC5zT//EABwQAAIBBQEAAAAAAAAAAAAAABEhABAxQVHw8f/aAAgBAQABPyHcQYOJx6gu5QlNxBEYnHiC7FjU/9oACAEBAAAAEIj/xAAaEAACAwEBAAAAAAAAAAAAAAABERBBUTGh/9oACAEBAAE/EPKciI8YyIpsaJgltnI9pyMh1HYimxskCEkNj//Z", "base64");
// Libwebp-encoded fixtures: simple lossless, extended with alpha, and
// animated with a 7×8 first frame on a 30×18 canvas.
const losslessWebp = Buffer.from("UklGRiwAAABXRUJQVlA4TB8AAAAvEgADAA+w//Mf8x8VyKRt8s2/06kYkxDR/wkwNy8AAA==", "base64");
const alphaWebp = Buffer.from("UklGRsAAAABXRUJQVlA4WAoAAAAQAAAAFgAAEgAAQUxQSBgAAAABDzD/ERGCTNqmX/07nYpRCRH9nwDuWcVWUDggggAAALAFAJ0BKhcAEwA+bS6SRqQioaEoDVCADYlAF2OYC5AN4Auf/0AP8BvKv/A/wHwgeQABNFxMAAD+8JtDITT6eNL04WvftzdNxjHHhSYDu8/+PheLWO/Tnxo/On2oMFOuJCNv7XXM92rh+MKxvB9ol8XsusZD/nqosp/+erQ1AAAAAAA=", "base64");
const animatedWebp = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAHQAAEQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAIAAAIAAAYAAAcAACgAAAJWUDhMDwAAAC8GwAEABxD9j/4HIqL/AQBBTk1GKAAAAAcAAAMAAAUAAAUAAFAAAABWUDhMDwAAAC8FQAEABxDR//4HIqL/AQA=", "base64");

// FFmpeg/libaom still: color=c=red:s=54x22; 1 frame, libaom-av1.
const stillAvif = Buffer.from("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAiAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAA2AAAAFgAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAqbWRhdAoKAAAAAqa1Nr5gEDIUEADAAAACgAAACzz8u0QBL7ZmtKA=", "base64");
const sizedBox = (type: string, ...parts: Buffer[]) => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((n, part) => n + part.length, 0));
  header.write(type, 4, 4, "latin1");
  return Buffer.concat([header, ...parts]);
};

test("static AVIF dimensions follow the primary item instead of the first spatial extent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-avif-primary-"));
  const file = join(dir, "写真.bin");
  const old = process.env.RENDRIX_FFPROBE;
  process.env.RENDRIX_FFPROBE = join(dir, "unavailable-ffprobe");
  try {
    await writeFile(file, stillAvif);
    expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 54, height: 22 });

    // Metadata-only variants: wider IDs and indices, with a thumbnail first.
    // No coded AV1 payload is needed to test the declared spatial extent.
    const full = Buffer.alloc(4);
    const hex = (text: string) => Buffer.from(text, "hex");
    const spatial = (w: number, h: number) => {
      const size = Buffer.alloc(8);
      size.writeUInt32BE(w);
      size.writeUInt32BE(h, 4);
      return sizedBox("ispe", full, size);
    };
    const item = (id: Buffer, type: string) => sizedBox("infe", hex("03000000"), id,
      hex("0000"), Buffer.from(type), hex("00"));
    const thumbnail = hex("00000012");
    const primary = hex("00010002");
    const ac = sizedBox("av1C", hex("81000c00"));
    const ipco = (type: string, width = 54) => sizedBox("ipco", spatial(8, 6),
      sizedBox(type, spatial(width, 22).subarray(8)), ac);
    const build = (options: { aspect?: string; type?: string; attrs?: string; width?: number } = {}) =>
      Buffer.concat([stillAvif.subarray(0, 32), sizedBox("meta", full,
        sizedBox("pitm", hex("01000000"), primary),
        sizedBox("iinf", hex("0100000000000002"), item(thumbnail, "av01"), item(primary, options.type ?? "av01")),
        sizedBox("iprp", ipco(options.aspect ?? "ispe", options.width),
          sizedBox("ipma", hex("0100000100000002"), thumbnail, hex("0200018003"),
            primary, hex(options.attrs ?? "0200028003"))))]);
    await writeFile(file, build());
    expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 54, height: 22 });

    for (const [bytes, reason] of [
      [stillAvif.subarray(0, stillAvif.length - 1), "truncated"],
      [build({ type: "grid" }), "direct AV1 primary image item"],
      [build({ aspect: "irot" }), "unsupported primary image properties"],
      [build({ attrs: "0200098003" }), "out of bounds"],
      [build({ attrs: "020002" }), "truncated image property list"],
      [build({ attrs: "0200020002" }), "duplicate"],
      [build({ attrs: "010003" }), "missing or duplicate ispe"],
      [build({ width: 0 }), "invalid primary image dimensions"],
    ] as const) {
      await writeFile(file, bytes);
      await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow(reason);
    }
  } finally {
    if (old === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test("dimensions reject remote and non-file inputs before starting FFprobe", async () => {
  for (const src of ["https://localhost/image.png", "pipe:0", "//server/image.png", "file:///tmp/image.png?x=1"]) {
    await expect(probeLocalImageDimensions(src, tmpdir())).rejects.toThrow("local");
  }
  await expect(probeLocalImageDimensions(tmpdir(), tmpdir())).rejects.toThrow("ordinary image file");
});

test("PNG dimensions validate the canvas header without FFprobe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-png-header-"));
  const p = join(dir, "source%03d.bin");
  const old = process.env.RENDRIX_FFPROBE;
  process.env.RENDRIX_FFPROBE = join(dir, "unavailable-ffprobe");
  try {
    await writeFile(p, png);
    expect(await probeLocalImageDimensions("source%03d.bin", dir)).toEqual({ width: 18, height: 12 });
    const update = (fn: (bytes: Buffer) => void) => {
      const copy = Buffer.from(png);
      fn(copy);
      copy.writeUInt32BE(Bun.hash.crc32(copy.subarray(12, 29)), 29);
      return copy;
    };
    const interlaced = update(bytes => { bytes[28] = 1; });
    await writeFile(p, interlaced);
    expect(await probeLocalImageDimensions(p, dir)).toEqual({ width: 18, height: 12 });
    const badCrc = Buffer.from(png);
    badCrc[32] = badCrc[32]! ^ 1;
    for (const invalid of [
      png.subarray(0, 32), badCrc, update(b => b.writeUInt32BE(14, 8)),
      update(b => { b[12] = b[12]! | 128; }),
      update(b => b.writeUInt32BE(0, 16)), update(b => b.writeUInt32BE(0x80000000, 20)),
      update(b => { b[24] = 4; }), update(b => { b[25] = 1; }),
      update(b => { b[26] = 1; }), update(b => { b[27] = 1; }),
      update(b => { b[28] = 2; }),
    ]) {
      await writeFile(p, invalid);
      await expect(probeLocalImageDimensions(p, dir)).rejects.toThrow("invalid PNG IHDR");
    }
  } finally {
    if (old === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = old;
    await rm(dir, { recursive: true, force: true });
  }
});

function jpegSegment(data: Buffer, marker: number, payload: Buffer, at = 2) {
  const segment = Buffer.from([0xff, marker, 0, 0]);
  segment.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([data.subarray(0, at), segment, payload, data.subarray(at)]);
}

function exifApp(orientation: number, little = true) {
  const exif = Buffer.from(little
    ? "45786966000049492a0008000000010012010300010000000100000000000000"
    : "4578696600004d4d002a00000008000101120003000000010001000000000000", "hex");
  if (little) exif.writeUInt16LE(orientation, 24);
  else exif.writeUInt16BE(orientation, 24);
  return exif;
}

test("JPEG frame headers are read without FFprobe and apply ordinary EXIF orientation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-jpeg-header-"));
  const file = join(dir, "写真%03d.bin");
  const old = process.env.RENDRIX_FFPROBE;
  const probe = old || Bun.which("ffprobe");
  process.env.RENDRIX_FFPROBE = join(dir, "unavailable-ffprobe");
  try {
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    expect(frame).toBeGreaterThan(0);
    const exif = exifApp(6);
    const bigEndian = exifApp(8, false);
    const malformed = exifApp(6);
    malformed.writeUInt32LE(0xfffffff8, 10);
    const afterFrame = frame + 2 + jpeg.readUInt16BE(frame + 2);
    const otherFrame = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 66, 0, 55, 1, 1, 17, 0]);
    const markerFill = Buffer.concat([jpeg.subarray(0, frame), Buffer.from([0xff, 0xff]), jpeg.subarray(frame)]);
    for (const [bytes, width, height] of [
      [jpeg, 20, 14],
      [progressiveJpeg, 27, 15],
      [jpegSegment(jpeg, 0xe1, exif), 14, 20],
      [jpegSegment(jpeg, 0xe1, bigEndian, afterFrame), 14, 20],
      [jpegSegment(jpeg, 0xe1, malformed), 20, 14],
      [jpegSegment(jpeg, 0xe1, exifApp(2)), 20, 14],
      [jpegSegment(jpeg, 0xe1, exifApp(255)), 20, 14],
      [jpegSegment(jpeg, 0xe2, otherFrame), 20, 14],
      [markerFill, 20, 14],
    ] as const) {
      await writeFile(file, bytes);
      expect(await probeLocalImageDimensions(file, dir)).toEqual({ width, height });
    }
    const deferredRows = Buffer.from(jpeg);
    deferredRows.writeUInt16BE(0, frame + 5);
    const badFrameSize = Buffer.from(jpeg);
    badFrameSize.writeUInt16BE(8, frame + 2);
    const largeHeader = jpegSegment(jpeg, 0xfe, Buffer.alloc(65533));
    for (const bytes of [jpeg.subarray(0, frame + 8), deferredRows, badFrameSize, largeHeader]) {
      await writeFile(file, bytes);
      // The fast path must not report fabricated sizes when it cannot decide.
      await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow("could not start ffprobe");
    }
    if (probe) {
      process.env.RENDRIX_FFPROBE = probe;
      // The oversized but valid one still works through the previous fallback.
      expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 20, height: 14 });
    }
  } finally {
    if (old === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test("local WebP dimensions are read without FFprobe, including subrectangle animations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-header-"));
  const file = join(dir, "画 像%03d.bin");
  const old = process.env.RENDRIX_FFPROBE;
  process.env.RENDRIX_FFPROBE = join(dir, "unavailable-ffprobe");
  try {
    for (const [bytes, width, height] of [
      [webp, 24, 16], [losslessWebp, 19, 13], [alphaWebp, 23, 19], [animatedWebp, 30, 18],
    ] as const) {
      await writeFile(file, bytes);
      expect(await probeLocalImageDimensions(file, dir)).toEqual({ width, height });
    }
    const update = (original: Buffer, fn: (bytes: Buffer) => void) => {
      const copy = Buffer.from(original);
      fn(copy);
      return copy;
    };
    for (const invalid of [
      webp.subarray(0, 19), webp.subarray(0, webp.length - 1),
      update(webp, b => b.writeUInt32LE(0xffffffff, 4)),
      update(webp, b => b.writeUInt32LE(0xffffffff, 16)),
      update(webp, b => { b[20] = b[20]! | 1; }),
      update(webp, b => { b[23] = 0; }),
      update(webp, b => b.writeUInt16LE(0, 26)),
      update(losslessWebp, b => { b[20] = 0; }),
      update(losslessWebp, b => { b[24] = b[24]! | 0x20; }),
      update(alphaWebp, b => b.writeUInt32LE(9, 16)),
      update(alphaWebp, b => b.fill(255, 24, 30)),
    ]) {
      await writeFile(file, invalid);
      await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow("invalid WebP header");
    }
  } finally {
    if (old === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = old;
    await rm(dir, { recursive: true, force: true });
  }
});

if (process.env.RENDRIX_FFPROBE || Bun.which("ffprobe")) test("scoped dimensions drive native output layout and support explicit asset mapping", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-dimensions-"));
  try {
    const assets = join(dir, "public");
    const input = join(dir, "scene.jsx");
    const p = join(assets, "画 像.png"), j = join(assets, "asset%03d.bin"), w = join(assets, "badge.webp"), invalid = join(assets, "invalid.png");
    await mkdir(assets);
    await Promise.all([writeFile(p, png), writeFile(j, jpeg), writeFile(w, webp), writeFile(invalid, "not an image")]);
    await expect(probeLocalImageDimensions(invalid, dir)).rejects.toThrow("supports local");
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
registerRoot(() => <Composition id="AssetSize" component={() => <AbsoluteFill style={{backgroundColor:"blue"}}/>}
  width={32} height={32} fps={20} durationInFrames={2}
  calculateMetadata={async () => {
    const source = staticFile("画 像.png");
    const [png, jpeg, webp] = await Promise.all([getImageDimensions(source),
      getImageDimensions("https://example.invalid/photo"), getImageDimensions("public/badge.webp")]);
    png.width = 100;
    const same = await getImageDimensions(source);
    return {width: same.width + jpeg.width + webp.width, height: same.height + jpeg.height + webp.height};
  }} />);`);
    const map = join(dir, "map.json");
    await writeFile(map, JSON.stringify({ "https://example.invalid/photo": j }));
    expect((await checkCompatibility(input, { assetMapPath: map })).issues).toEqual([]);
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_ASSET_MAP: map } });
      const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exit) throw new Error(err);
      return JSON.parse(out);
    };
    expect(await run("compositions", input, "--remotion-entry")).toEqual([
      { id: "AssetSize", folder: [], width: 62, height: 42, fps: 20, durationInFrames: 2 },
    ]);
    if (process.env.RENDRIX_ENGINE) {
      const out = join(dir, "result.png");
      await run("still", input, "--remotion-entry", "--renderer", "cpu", "--composition", "AssetSize", "--out", out);
      const bytes = await readFile(out);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([62, 42]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("ordinary local SVG dimensions are read without FFprobe and fail closed for unknown sizing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-svg-metadata-"));
  const prefix = '<svg xmlns="http://www.w3.org/2000/svg"';
  try {
    const source = join(dir, "file.svg");
    await writeFile(source, '\uFEFF<!-- width="500" -->' + prefix + " viewBox='0 0 8 4' height='20px' width=\"40\"/>");
    expect(await probeLocalImageDimensions(source, dir)).toEqual({ width: 40, height: 20 });
    for (const [attrs, width, height] of [
      ['viewBox="0 0 40 20"', 300, 150],
      ['viewBox="-1, +2.25, 2e1, 4e1"', 75, 150],
      ['viewBox="0 0 16 9"', 267, 150],
      ['viewBox="0 0 24 24" width="100%" height="100%"', 150, 150],
      ['viewBox="0 0 50 25" width="84px"', 84, 42],
      ['viewBox="0 0 9 3" width="100%" height="20px"', 60, 20],
    ] as const) {
      await writeFile(source, prefix + " " + attrs + "/>");
      expect(await probeLocalImageDimensions(source, dir)).toEqual({ width, height });
    }
    for (const [value, reason] of [
      [prefix + ' viewBox="0 0 0 20"/>', "valid aspect-ratio"],
      [prefix + ' viewBox="0 0 20 -20"/>', "valid aspect-ratio"],
      [prefix + ' viewBox="0,0,,24,24"/>', "valid aspect-ratio"],
      [prefix + ' viewBox="0 0 24 24 7"/>', "valid aspect-ratio"],
      [prefix + ' viewBox="0 0 24 24" width="42em"/>', "explicit positive integer"],
      [prefix + ' viewBox="0 0 24 24" height="50%"/>', "explicit positive integer"],
      [prefix + ' viewBox="0 0 48 24" preserveAspectRatio="none"/>', "valid aspect-ratio"],
      [prefix + ' viewBox="0 0 1000 0.1"/>', "out-of-range pixel dimensions"],
      [prefix + ' width="100%" height="20"/>', "explicit positive integer"],
      [prefix + ' width="40" height="20" style="width:80px"/>', "no root style"],
      [prefix + ' width="40" height="20"><style>svg{width:80px}</style></svg>', "CSS sizing"],
      [prefix + ' width="40" width="80" height="20"/>', "root attributes"],
      ['<!DOCTYPE svg SYSTEM "file:///no-access">' + prefix + ' width="40" height="20"/>', "supports local"],
      [prefix + ' width="0" height="20"/>', "explicit positive integer"],
      [prefix + ' width="40" height="20"><!--' + " ".repeat(1024 * 1024) + '--></svg>', "exceeds 1 MiB"],
    ] as const) {
      await writeFile(source, value);
      await expect(probeLocalImageDimensions(source, dir)).rejects.toThrow(reason);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("local PNG dimensions drive a native still without FFprobe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-png-still-"));
  try {
    const input = join(dir, "entry.jsx");
    const out = join(dir, "out.png");
    await writeFile(join(dir, "badge.png"), png);
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, Img, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
const Scene = () => <AbsoluteFill><Img src={staticFile("badge.png")} /></AbsoluteFill>;
registerRoot(() => <Composition id="Png" component={Scene}
  width={32} height={32} fps={20} durationInFrames={2}
  calculateMetadata={() => getImageDimensions(staticFile("badge.png"))} />);
`);
    const render = Bun.spawnSync([process.execPath, cli, "still", input, "--remotion-entry", "--public-dir", dir,
      "--renderer", "cpu", "--composition", "Png", "--out", out],
    { env: { ...process.env, RENDRIX_FFPROBE: join(dir, "unavailable-ffprobe-for-png") } });
    if (render.exitCode !== 0) throw new Error(render.stderr.toString());
    const bytes = await readFile(out);
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([18, 12]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("animated WebP, progressive JPEG and static AVIF set native composition dimensions without FFprobe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-jpeg-layout-"));
  try {
    const input = join(dir, "entry.jsx");
    const out = join(dir, "still.png");
    await writeFile(join(dir, "animated.webp"), animatedWebp);
    await writeFile(join(dir, "progressive.jpg"), progressiveJpeg);
    await writeFile(join(dir, "static.avif"), stillAvif);
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
registerRoot(() => <>{[["Webp", "animated.webp"], ["Jpeg", "progressive.jpg"], ["Avif", "static.avif"]].map(([id, file]) =>
  <Composition key={id} id={id} component={() => <AbsoluteFill style={{backgroundColor:"blue"}}/>}
    width={32} height={32} fps={20} durationInFrames={2}
    calculateMetadata={() => getImageDimensions(staticFile(file))} />)}</>);
`);
    const common = [input, "--remotion-entry", "--public-dir", dir];
    const env = { ...process.env, RENDRIX_FFPROBE: join(dir, "unavailable-ffprobe-for-webp") };
    const run = (args: string[]) => {
      const result = Bun.spawnSync([process.execPath, cli, ...args], { env });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout;
    };
    expect(JSON.parse(run(["compositions", ...common]).toString())).toEqual([
      { id: "Webp", folder: [], width: 30, height: 18, fps: 20, durationInFrames: 2 },
      { id: "Jpeg", folder: [], width: 27, height: 15, fps: 20, durationInFrames: 2 },
      { id: "Avif", folder: [], width: 54, height: 22, fps: 20, durationInFrames: 2 },
    ]);
    if (process.env.RENDRIX_ENGINE) {
      for (const [id, width, height] of [["Webp", 30, 18], ["Jpeg", 27, 15], ["Avif", 54, 22]] as const) {
        run(["still", ...common, "--renderer", "cpu", "--composition", id, "--out", out]);
        const png = await readFile(out);
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("a local SVG drives actual native MP4 dimensions and renders as an image", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-svg-still-"));
  const entry = fileURLToPath(new URL("./fixtures/remotion-scope/svg-metadata.jsx", import.meta.url));
  const assetDir = fileURLToPath(new URL("./fixtures/remotion-scope/public/", import.meta.url));
  try {
    const out = join(dir, "asset.mp4"), raw = join(dir, "asset.rgba");
    // Composition discovery reads the SVG without spawning FFprobe.
    const catalog = Bun.spawnSync([process.execPath, cli, "compositions", entry, "--remotion-entry", "--public-dir", assetDir],
    { env: { ...process.env, RENDRIX_FFPROBE: join(dir, "unavailable-ffprobe-for-svg") } });
    if (catalog.exitCode !== 0) throw new Error(catalog.stderr.toString());
    expect(JSON.parse(catalog.stdout.toString())).toEqual([
      { id: "SvgBadge", folder: [], width: 64, height: 48, fps: 10, durationInFrames: 2 },
    ]);
    const render = Bun.spawnSync([process.execPath, cli, "render", entry, "--remotion-entry", "--public-dir", assetDir,
      "--renderer", "cpu", "--composition", "SvgBadge", "--out", out, "--raw-frames", raw]);
    if (render.exitCode !== 0) throw new Error(render.stderr.toString());
    expect(JSON.parse(render.stdout.toString()).probe.streams[0]).toMatchObject({
      width: 64, height: 48, nb_read_frames: "2", duration: "0.200000",
    });
    const pixels = await readFile(raw);
    const at = (x: number, y: number) => [...pixels.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
    expect(at(16, 24)).toEqual([255, 0, 0, 255]);
    expect(at(48, 24)).toEqual([0, 0, 255, 255]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("derived SVG size drives actual native Img placement and MP4 dimensions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-svg-intrinsic-"));
  try {
    const input = join(dir, "svg-entry.jsx");
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, Img, registerRoot, staticFile, useVideoConfig } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
const Scene = ({ file }) => {
  const {width,height} = useVideoConfig();
  return <AbsoluteFill style={{background:"lime"}}>
    <Img src={staticFile(file)} style={{position:"absolute",top:0,left:0,width:width-4,height:height-4}} />
  </AbsoluteFill>;
};
registerRoot(() => <Composition id="Svg" component={Scene} width={32} height={32} fps={20} durationInFrames={2}
  defaultProps={{file:"logo.svg"}}
  calculateMetadata={async ({props}) => {
    const {width,height} = await getImageDimensions(staticFile(props.file));
    return {width:width+4,height:height+4};
  }} />);
`);
    for (const [name, attrs, width, height] of [
      ["logo", 'viewBox="-20 -10 40 20"', 300, 150],
      ["single", 'viewBox="-20 -10 40 20" width="84px"', 84, 42],
      ["height", 'viewBox="-20 -10 40 20" width="100%" height="64"', 128, 64],
      ["implicit-width", 'viewBox="-20 -10 40 20" height="64"', 128, 64],
      ["percent-height", 'viewBox="-20 -10 40 20" width="84" height="100%"', 84, 42],
    ] as const) {
      const file = name + ".svg", out = join(dir, name + ".mp4"), raw = join(dir, name + ".rgba");
      await writeFile(join(dir, file), '<svg xmlns="http://www.w3.org/2000/svg" ' + attrs +
        '><rect x="-20" y="-10" width="20" height="20" fill="red"/>' +
        '<rect x="0" y="-10" width="20" height="20" fill="blue"/></svg>');
      const child = Bun.spawnSync([process.execPath, cli, "render", input, "--remotion-entry", "--public-dir", dir,
        "--renderer", "cpu", "--frames", "1", "--props", JSON.stringify({file}), "--out", out, "--raw-frames", raw]);
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      const info = JSON.parse(child.stdout.toString()).probe.streams[0];
      expect(info).toMatchObject({width:width+4, height:height+4, nb_read_frames:"1"});
      const rgba = await readFile(raw);
      const color = (x: number, y: number) => [...rgba.subarray(4 * (y * (width + 4) + x), 4 * (y * (width + 4) + x + 1))];
      expect(color(2, height - 2), name).toEqual([255, 0, 0, 255]);
      expect(color(width - 2, height - 2), name).toEqual([0, 0, 255, 255]);
      expect(color(width + 1, 2), name).toEqual([0, 255, 0, 255]);
      expect(color(2, height + 1), name).toEqual([0, 255, 0, 255]);
    }
  } finally { await rm(dir, {recursive:true, force:true}); }
}, 30_000);

test("native Img converts local still AVIF once and reports unsupported input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-avif-cache-"));
  try {
    await writeFile(join(dir, "写真 #1.AVIF"), stillAvif);
    const resolveImage = createLocalStillImageAdapter(dir, dir);
    expect(resolveImage("./image.png")).toBe("./image.png");
    const result = resolveImage("写真 #1.AVIF") as string;
    const pixels = await readFile(fileURLToPath(result));
    expect(pixels.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([pixels.readUInt32BE(16), pixels.readUInt32BE(20)]).toEqual([54, 22]);
    expect(resolveImage("写真 #1.AVIF")).toBe(result);
    expect((await readdir(dir)).filter(name => name.startsWith("still-avif-"))).toHaveLength(1);
    expect(await readdir(dirname(fileURLToPath(result)))).toEqual(["picture.png"]);

    expect(() => decodeStillAvif(stillAvif, dir, 54 * 22 * 4 - 1)).toThrow("decoded-pixel budget");
    const animated = Buffer.from(stillAvif);
    animated.write("avis", 8);
    expect(() => decodeStillAvif(animated, dir, 64 * 1024)).toThrow("use AnimatedImage");
    const tooBig = Buffer.from(stillAvif);
    tooBig.writeUInt32BE(9000, tooBig.indexOf("ispe") + 8);
    expect(() => decodeStillAvif(tooBig, dir, Number.MAX_SAFE_INTEGER)).toThrow("decoded-pixel budget");
    expect(() => decodeStillAvif(stillAvif.subarray(0, -1), dir, 64 * 1024)).toThrow("truncated");
    const corrupt = Buffer.from(stillAvif);
    corrupt.fill(0, corrupt.indexOf("mdat") + 4);
    expect(() => decodeStillAvif(corrupt, dir, 64 * 1024)).toThrow("AVIF");
    expect((await readdir(dir)).filter(name => name.startsWith("still-avif-"))).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Img draws staticFile, bundled import and mapped static AVIF in native output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-img-avif-output-"));
  try {
    const assets = join(dir, "public");
    await mkdir(assets);
    await Promise.all([
      writeFile(join(assets, "写真 #1.avif"), stillAvif),
      writeFile(join(dir, "写真 #2.avif"), stillAvif),
      writeFile(join(dir, "map.json"), JSON.stringify({ "https://example.invalid/photo": "写真 #2.avif" })),
    ]);
    const input = join(dir, "scene.jsx");
    await writeFile(input, `
import React from "react";
import { Composition, Img, registerRoot, staticFile, useCurrentFrame } from "remotion";
import src from "./写真 #2.avif";
const sources = [staticFile("写真 #1.avif"), src, "https://example.invalid/photo"];
function Picture() {
  const frame = useCurrentFrame();
  return <div style={{width:"100%",height:"100%",backgroundColor:"blue"}}>
    {sources.map((url, i) => <Img key={url} src={url} style={{position:"absolute",left:4 + i * 60,top:3 + frame}}/>)}
  </div>;
}
registerRoot(() => <Composition id="Photo" component={Picture}
  width={184} height={34} fps={5} durationInFrames={2}/>);`);
    const run = (...argv: string[]) => {
      const child = Bun.spawnSync([process.execPath, cli, ...argv], { env: process.env });
      if (!child.success) throw new Error(child.stderr.toString());
    };
    const base = [input, "Photo", "--remotion-entry", "--renderer", "cpu", "--asset-map", join(dir, "map.json")];
    const out = join(dir, "still.png");
    const frames = join(dir, "raw");
    run("still", ...base, "--out", out);
    run("render", ...base, "--out", join(dir, "photo.mp4"), "--raw-frames", frames);
    const raw = await readFile(frames);
    const stride = 184 * 34 * 4;
    expect(raw.length).toBe(2 * stride);
    const still = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
      "-i", out, "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "-"]);
    if (!still.success) throw new Error(still.stderr.toString());
    expect(still.stdout.length).toBe(stride);
    expect(Buffer.compare(still.stdout, raw.subarray(0, stride))).toBe(0);
    for (const [f, rgba] of [raw.subarray(0, stride), raw.subarray(stride)].entries()) {
      const pixel = (x: number, y: number) => [...rgba.subarray((y * 184 + x) * 4, (y * 184 + x) * 4 + 4)];
      expect(pixel(0, 0)).toEqual([0, 0, 255, 255]);
      const reference = pixel(8, 10);
      expect(reference[0]).toBeGreaterThan(230);
      expect(reference[1]).toBeLessThan(3);
      expect(reference[2]).toBeLessThan(3);
      expect(reference[3]).toBe(255);
      expect(pixel(68, 10)).toEqual(reference);
      expect(pixel(128, 10)).toEqual(reference);
      expect(pixel(8, 3)).toEqual(f === 1 ? [0, 0, 255, 255] : reference);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped JPEG EXIF orientations match the actual native pixels and dimensions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-jpeg-orientation-"));
  const width = 24, height = 16;
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      rgb[at] = x * 9;
      rgb[at + 1] = y * 14;
      rgb[at + 2] = (x * 7 + y * 11) % 213;
    }
  }
  try {
    const encode = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
      "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "24x16", "-i", "pipe:0",
      "-frames:v", "1", "-c:v", "mjpeg", "-threads", "1", "-f", "image2pipe", "pipe:1"], { stdin: rgb });
    if (encode.exitCode !== 0) throw new Error(encode.stderr.toString());
    const entry = join(dir, "entry.jsx");
    await writeFile(entry, `
import React from "react";
import { AbsoluteFill, Composition, Img, staticFile, registerRoot } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
const Photo = ({ file }) => <AbsoluteFill>
  <Img src={staticFile(file)} style={{width: "100%", height: "100%"}} />
</AbsoluteFill>;
registerRoot(() => <Composition id="Photo" component={Photo}
  defaultProps={{file:"original.jpg"}} width={24} height={16} fps={10} durationInFrames={1}
  calculateMetadata={({props}) => getImageDimensions(staticFile(props.file))} />);
`);
    await writeFile(join(dir, "original.jpg"), encode.stdout);
    const run = async (file: string, w: number, h: number) => {
      const out = join(dir, file + ".mp4"), raw = join(dir, file + ".rgba");
      const result = Bun.spawnSync([process.execPath, cli, "render", entry, "--remotion-entry", "--public-dir", dir,
        "--renderer", "cpu", "--composition", "Photo", "--props", JSON.stringify({ file }), "--out", out, "--raw-frames", raw]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      expect(JSON.parse(result.stdout.toString()).probe.streams[0]).toMatchObject({ width: w, height: h, nb_read_frames: "1" });
      const rgba = await readFile(raw);
      expect(rgba.length).toBe(w * h * 4);
      return rgba;
    };
    const source = await run("original.jpg", width, height);
    expect(source.subarray(0, 4).equals(source.subarray(-4))).toBe(false);
    const scan = encode.stdout.indexOf(Buffer.from([0xff, 0xda]));
    expect(scan).toBeGreaterThan(0);
    for (let id = 1; id <= 8; id++) {
      const file = `写真-${id}.jpg`;
      await writeFile(join(dir, file), jpegSegment(encode.stdout, 0xe1, exifApp(id, id % 2 === 0), id === 8 ? scan : 2));
      const w = id >= 5 ? height : width, h = id >= 5 ? width : height;
      const actual = await run(file, w, h);
      const expected = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const coordinates = [[x, y], [width - 1 - x, y],
            [width - 1 - x, height - 1 - y], [x, height - 1 - y],
            [y, x], [y, height - 1 - x], [width - 1 - y, height - 1 - x], [width - 1 - y, x]];
          const [sx, sy] = coordinates[id - 1]!;
          const from = (sy! * width + sx!) * 4;
          source.copy(expected, (y * w + x) * 4, from, from + 4);
        }
      }
      expect(actual.equals(expected), `EXIF orientation ${id}`).toBe(true);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
