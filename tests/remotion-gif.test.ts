import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { createLocalGifAdapter, gifFrameIndex, gifTimeline } from "../packages/rendrix/src/remotion-gif";
import { probeLocalImageDimensions } from "../packages/rendrix/src/remotion-image-metadata";
import { withPreviewSession } from "../packages/rendrix/src/render";

// Original four-color fixture: variable delays, transparent subrectangles, and
// keep, restore-to-background and restore-to-previous disposal methods.
const gif = Buffer.from("R0lGODlhUAAoAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAAUAAoAAAIewABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkxgDqFzJMgDKji1jvuQYs+XMjTVZ3tSYc+XOjD1V/kwZdOjFoC6NVkSqdGnRphOZQp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTqhUZEAAh+QQJFAAAACwEAAoAHQALAIEAAAAA/wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgAh+QQNDwAAACwoAAoACwALAIEAAAAAAP8AAAAAAAAIFQADCBxIsKDBgwgTKlzIsKHDhwECAgAh+QQFGQAAACwoAAoAHQALAIEAAAD//wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgA7", "base64");
// Widen the logical screen without changing any encoded frame rectangles.
const wideGif = Buffer.from(gif);
wideGif.writeUInt16LE(96, 6);
wideGif.writeUInt16LE(48, 8);
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const shortDelays = Buffer.from(gif);
let offset = 0;
for (const delay of [0, 1, 2, 3]) {
  offset = shortDelays.indexOf(Buffer.from([0x21, 0xf9, 4]), offset) + 4;
  shortDelays.writeUInt16LE(delay, offset);
}

test("GIF timeline uses centisecond boundaries, zero-delay default, and all three legacy loop modes", () => {
  const ordinary = gifTimeline(gif);
  expect(ordinary).toEqual({ width: 80, height: 40, ends: [10, 30, 45, 70], fileBytes: gif.length });
  expect(gifTimeline(shortDelays).ends).toEqual([10, 11, 13, 16]);
  const sample = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 13, 14, 15, 19, 27, 28];
  const pick = (rate: number, mode: "loop" | "pause-after-finish" | "unmount-after-finish") =>
    sample.map(frame => gifFrameIndex(ordinary.ends, frame, 20, rate, mode));
  expect(pick(1, "loop")).toEqual([0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 3, 0, 0, 1, 3, 0]);
  expect(pick(2, "loop")).toEqual([0, 1, 1, 2, 2, 3, 3, 1, 1, 2, 3, 0, 1, 3, 3, 0]);
  expect(pick(1, "pause-after-finish").slice(-5)).toEqual([3, 3, 3, 3, 3]);
  expect(pick(1, "unmount-after-finish").slice(-5)).toEqual([null, null, null, null, null]);
  expect(gifFrameIndex([10, 11, 13, 16], 11, 100, 1, "loop")).toBe(2);
  expect(gifFrameIndex([10, 11, 13, 16], 16, 100, 1, "loop")).toBe(0);
});

test("GIF metadata is local, bounded, and rejects broken data without starting a decoder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-meta-"));
  try {
    await writeFile(join(dir, "sample.gif"), gif);
    const get = createLocalGifAdapter(dir, dir, src => src).getGifDurationInSeconds;
    expect(await get("sample.gif")).toBe(0.7);
    await expect(get("https://example.invalid/sample.gif")).rejects.toThrow("local");
    await expect(get("sample.gif", { requestInit: {} })).rejects.toThrow("requestInit");
    for (const file of [gif.subarray(0, 40), gif.subarray(0, -1), Buffer.alloc(20)]) {
      expect(() => gifTimeline(file)).toThrow("malformed");
    }
    const large = Buffer.from(gif);
    large.writeUInt16LE(2049, 6);
    expect(() => gifTimeline(large)).toThrow("dimensions");
    // Same valid frame block repeated past the 1024-frame budget.
    const img = gif.indexOf(Buffer.from([0x21, 0xf9, 4]));
    const next = gif.indexOf(Buffer.from([0x21, 0xf9, 4]), img + 3);
    const frame = gif.subarray(img, next);
    expect(() => gifTimeline(Buffer.concat([gif.subarray(0, img),
      ...Array(1025).fill(frame), Buffer.from([0x3b])]))).toThrow("1024 frames");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("getImageDimensions measures the GIF logical canvas independent of filename and validates container bounds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-dimensions-"));
  try {
    const file = join(dir, "GIFシート%03d.bin");
    await writeFile(file, wideGif);
    expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 96, height: 48 });
    await writeFile(file, gif);
    expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 80, height: 40 });
    const gif87 = Buffer.from("R0lGODdhAQABAIAAAAAAAAAAACwAAAAAAQABAAACAkQBADs=", "base64");
    await writeFile(file, gif87);
    expect(await probeLocalImageDimensions(file, dir)).toEqual({ width: 1, height: 1 });
    for (const clip of [wideGif.subarray(0, 12), wideGif.subarray(0, -1)]) {
      await writeFile(file, clip);
      await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow("malformed");
    }
    const bad = Buffer.from(wideGif);
    bad.writeUInt16LE(2049, 6);
    await writeFile(file, bad);
    await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow("GIF dimensions");
    await writeFile(file, wideGif);
    await truncate(file, 16 * 1024 * 1024 + 1);
    await expect(probeLocalImageDimensions(file, dir)).rejects.toThrow("exceeds 16 MiB");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("GIF metadata selects native MP4 dimensions before decoding the actual animation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-meta-export-"));
  try {
    const assets = join(dir, "media"), entry = join(dir, "scene.jsx"), mapping = join(dir, "asset-map.json");
    const file = join(assets, "透 過.gif");
    const out = join(dir, "crop.mp4"), raw = join(dir, "frames.rgba");
    await mkdir(assets);
    await Promise.all([writeFile(file, wideGif),
      writeFile(mapping, JSON.stringify({ "https://example.invalid/fixture.gif": file })),
      writeFile(entry, `
import {AbsoluteFill, AnimatedImage, Composition, registerRoot, staticFile} from "remotion";
import {getImageDimensions} from "@remotion/media-utils";
const local = staticFile("透 過.gif"), mapped = "https://example.invalid/fixture.gif";
function Video() {
  return <AbsoluteFill style={{backgroundColor:"#113355"}}>
    <AnimatedImage src={local}/>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="GifCanvas" component={Video} width={8} height={8}
  fps={20} durationInFrames={3} calculateMetadata={async () => {
    const pair = await Promise.all([getImageDimensions(local), getImageDimensions(mapped)]);
    if (pair[0].width !== pair[1].width || pair[0].height !== pair[1].height) throw Error("GIF mapping disagrees");
    return pair[0];
  }} />);`)]);
    const environment = { ...process.env, RENDRIX_ASSET_MAP: mapping };
    const launch = (args: string[], env: NodeJS.ProcessEnv = environment) => {
      const child = Bun.spawnSync([process.execPath, cli, ...args, "--remotion-entry", "--public-dir", assets],
        { env, stdout: "pipe", stderr: "pipe" });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      return JSON.parse(child.stdout.toString());
    };
    // Enforce that geometry is available without either tool.
    expect(launch(["compositions", entry], { ...environment,
      RENDRIX_FFPROBE: join(dir, "no-ffprobe"), RENDRIX_FFMPEG: join(dir, "no-ffmpeg"),
    })).toEqual([{ id: "GifCanvas", folder: [], width: 96, height: 48, fps: 20, durationInFrames: 3 }]);
    const result = launch(["render", entry, "GifCanvas", out, "--renderer", "cpu", "--muted", "--raw-frames", raw]);
    expect(result.probe.streams).toMatchObject([{ codec_name: "h264", width: 96, height: 48, nb_read_frames: "3" }]);
    const pixels = await readFile(raw);
    expect(pixels.length).toBe(96 * 48 * 3 * 4);
    const pixel = (frame: number, x: number, y: number) => {
      const at = ((frame * 48 + y) * 96 + x) * 4;
      return [...pixels.subarray(at, at + 4)];
    };
    expect(pixel(0, 9, 15)).toEqual([255, 0, 0, 255]);
    expect(pixel(0, 27, 15)).toEqual([17, 51, 85, 255]);
    expect(pixel(2, 27, 15)).toEqual([0, 255, 0, 255]);
    expect(pixel(2, 92, 45)).toEqual([17, 51, 85, 255]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

const fixture = `
import {AbsoluteFill, Composition, Sequence, registerRoot, staticFile} from "remotion";
import {Gif, getGifDurationInSeconds} from "@remotion/gif";
import short from "./short-delays.gif";
const source = staticFile("透 過.gif");
const behaviors = ["loop", "loop", "pause-after-finish", "unmount-after-finish", "loop", "loop"];
function Scene() {
  return <AbsoluteFill style={{backgroundColor:"#778899"}}>{behaviors.map((loopBehavior,i) =>
    <div key={i} style={{position:"absolute",left:i%3*80,top:Math.floor(i/3)*40}}>
      <Sequence from={i===4?3:0} layout="none">
        <Gif src={i===5?short:i===2?"https://example.invalid/blocks":source}
          width={80} height={40} fit="fill" loopBehavior={loopBehavior} playbackRate={i===1?2:1} />
      </Sequence>
    </div>
  )}</AbsoluteFill>;
}
registerRoot(() => <Composition id="GifTiming" component={Scene} width={240} height={80}
  fps={20} durationInFrames={1} calculateMetadata={async () => {
    const seconds = await getGifDurationInSeconds(source);
    const shortSeconds = await getGifDurationInSeconds(short);
    if (seconds !== .7 || shortSeconds !== .16) throw Error("Unexpected GIF timing");
    return {durationInFrames: Math.round(seconds * 40) + 1};
  }} />);`;

test.skipIf(!process.env.RENDRIX_ENGINE)("native GIF preserves disposal, playback rate, repeats, offsets and decode-free metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-render-"));
  try {
    const assets = join(dir, "other-public");
    await mkdir(assets);
    const entry = join(dir, "scene.jsx"), short = join(dir, "short-delays.gif"), file = join(assets, "透 過.gif");
    const mapping = join(dir, "map.json");
    await Promise.all([writeFile(entry, fixture), writeFile(short, shortDelays), writeFile(file, gif),
      writeFile(mapping, JSON.stringify({ "https://example.invalid/blocks": file }))]);
    expect((await checkCompatibility(entry)).issues).toEqual([]);
    const catalog = Bun.spawnSync([process.execPath, cli, "compositions", entry, "--remotion-entry", "--public-dir", assets],
      { env: { ...process.env, RENDRIX_FFMPEG: join(dir, "missing-ffmpeg") }, stdout: "pipe", stderr: "pipe" });
    if (catalog.exitCode !== 0) throw new Error(catalog.stderr.toString());
    expect(JSON.parse(catalog.stdout.toString())).toMatchObject([{ id: "GifTiming", durationInFrames: 29 }]);
    const out = join(dir, "video.mp4"), raw = join(dir, "video.rgba");
    const p = Bun.spawnSync([process.execPath, cli, "render", entry, out, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", assets, "--raw-frames", raw, "--muted"],
      { env: { ...process.env, RENDRIX_ASSET_MAP: mapping }, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    expect(JSON.parse(p.stdout.toString()).probe.streams[0]).toMatchObject({ nb_read_frames: "29" });
    const pixels = await readFile(raw);
    expect(pixels.length).toBe(240 * 80 * 4 * 29);
    const state = (frame: number, box: number) => [9,27,45,63].map((left, i) => {
      const x = left + (box % 3) * 80, y = 15 + Math.floor(box / 3) * 40;
      const at = ((frame * 80 + y) * 240 + x) * 4;
      const rgb = [...pixels.subarray(at, at + 4)];
      if (rgb[0] === 119 && rgb[1] === 136 && rgb[2] === 153 && rgb[3] === 255) return ".";
      expect(rgb).toEqual([[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,0,255]][i]!);
      return "RGBY"[i];
    }).join("");
    for (const [frame, values] of [
      [0, ["R...", "R...", "R...", "R...", "....", "R..."]],
      [2, ["RG..", "RG..", "RG..", "RG..", "....", "RG.."]],
      [3, ["RG..", "..B.", "RG..", "RG..", "R...", "...Y"]],
      [6, ["..B.", "...Y", "..B.", "..B.", "RG..", "...Y"]],
      [9, ["...Y", "RG..", "...Y", "...Y", "..B.", "...Y"]],
      [14, ["R...", "R...", "...Y", "....", "...Y", "R..."]],
      [28, ["R...", "R...", "...Y", "....", "...Y", "..B."]],
    ] as const) {
      expect(Array.from({ length: 6 }, (_, box) => state(frame, box))).toEqual([...values]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("GIF preview can seek backwards through its cached decoded frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-gif-preview-"));
  try {
    const input = join(dir, "entry.jsx"), file = join(dir, "animation.gif");
    await writeFile(file, gif);
    await writeFile(input, `
import {Composition, registerRoot} from "remotion";
import {Gif} from "@remotion/gif";
import animation from "./animation.gif";
registerRoot(() => <Composition id="Seek" component={() => <Gif src={animation} width={80} height={40}/>}
  fps={20} width={80} height={40} durationInFrames={29} />);
`);
    await withPreviewSession({ input, remotionEntry: true, renderer: "cpu" }, async preview => {
      const buffers: Buffer[] = [];
      for (const [i, frame] of [13, 1, 27, 14, 1].entries()) {
        const out = join(dir, `frame-${i}.png`);
        await preview.seek({ frame, out });
        buffers.push(await readFile(out));
      }
      expect(buffers[0]!.equals(buffers[2]!)).toBe(true);
      expect(buffers[1]!.equals(buffers[3]!)).toBe(true);
      expect(buffers[1]!.equals(buffers[4]!)).toBe(true);
      expect(buffers[0]!.equals(buffers[1]!)).toBe(false);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
