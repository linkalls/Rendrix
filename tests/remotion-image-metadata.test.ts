import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { probeLocalImageDimensions } from "../packages/rendrix/src/remotion-image-metadata";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABIAAAAMCAIAAADgcHrrAAAAGElEQVR4nGPkqrjDQDpgIkPPqLZRbUQBAKR7AXaT66rEAAAAAElFTkSuQmCC", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAOABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAvUOAA//2Q==", "base64");
const webp = Buffer.from("UklGRkYAAABXRUJQVlA4IDoAAABQAwCdASoYABAAPm0skkWkIqGYBABABsSgB2APwA/AABEQAAD+7CZf//qC0NfL8aL//6MG/yi+WMAA", "base64");
// Libwebp-encoded fixtures: simple lossless, extended with alpha, and
// animated with a 7×8 first frame on a 30×18 canvas.
const losslessWebp = Buffer.from("UklGRiwAAABXRUJQVlA4TB8AAAAvEgADAA+w//Mf8x8VyKRt8s2/06kYkxDR/wkwNy8AAA==", "base64");
const alphaWebp = Buffer.from("UklGRsAAAABXRUJQVlA4WAoAAAAQAAAAFgAAEgAAQUxQSBgAAAABDzD/ERGCTNqmX/07nYpRCRH9nwDuWcVWUDggggAAALAFAJ0BKhcAEwA+bS6SRqQioaEoDVCADYlAF2OYC5AN4Auf/0AP8BvKv/A/wHwgeQABNFxMAAD+8JtDITT6eNL04WvftzdNxjHHhSYDu8/+PheLWO/Tnxo/On2oMFOuJCNv7XXM92rh+MKxvB9ol8XsusZD/nqosp/+erQ1AAAAAAA=", "base64");
const animatedWebp = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAHQAAEQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAIAAAIAAAYAAAcAACgAAAJWUDhMDwAAAC8GwAEABxD9j/4HIqL/AQBBTk1GKAAAAAcAAAMAAAUAAAUAAFAAAABWUDhMDwAAAC8FQAEABxDR//4HIqL/AQA=", "base64");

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
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const map = join(dir, "map.json");
    await writeFile(map, JSON.stringify({ "https://example.invalid/photo": j }));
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
    for (const [value, reason] of [
      [prefix + ' viewBox="0 0 40 20"/>', "explicit positive integer"],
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

test("an animated WebP canvas sets composition dimensions without FFprobe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-layout-"));
  try {
    const input = join(dir, "entry.jsx");
    const out = join(dir, "still.png");
    await writeFile(join(dir, "animated.webp"), animatedWebp);
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
registerRoot(() => <Composition id="Webp" component={() => <AbsoluteFill style={{backgroundColor:"blue"}}/>}
  width={32} height={32} fps={20} durationInFrames={2}
  calculateMetadata={() => getImageDimensions(staticFile("animated.webp"))} />);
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
    ]);
    if (process.env.RENDRIX_ENGINE) {
      run(["still", ...common, "--renderer", "cpu", "--composition", "Webp", "--out", out]);
      const png = await readFile(out);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([30, 18]);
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
