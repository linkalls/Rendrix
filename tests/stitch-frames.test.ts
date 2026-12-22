import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCancelSignal, renderFrames, stitchFramesToVideo } from "rendrix/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const ffmpegAvailable = !!Bun.which(ffmpeg) && !!Bun.which(ffprobe);
const size = { width: 64, height: 48, fps: 24 } as const;
const frameBytes = size.width * size.height * 3;

function command(...args: string[]) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

function makeFrame(path: string, color: string, dimensions = "64x48", rgba = false) {
  command(ffmpeg, "-v", "error", "-f", "lavfi", "-i",
    `color=${color}:s=${dimensions}${rgba ? ",format=rgba" : ""}`,
    "-frames:v", "1", "-threads", "1", path);
}

function readVideo(path: string) {
  return command(ffmpeg, "-v", "error", "-i", path, "-an", "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1");
}

test("stitch rejects remote paths, ambiguous cancellation, foreign assets and invalid settings", async () => {
  const base = { ...size, frames: ["not-needed.png"] };
  await expect(stitchFramesToVideo({ ...base, frames: [] })).rejects.toThrow("1 to 100,000");
  await expect(stitchFramesToVideo({ ...base, frames: ["https://example.test/img.png"] })).rejects.toThrow("local frame");
  await expect(stitchFramesToVideo({ ...base, frames: [{ path: "a.png", holdFrames: 0 }] })).rejects.toThrow("positive integer");
  await expect(stitchFramesToVideo({ ...base, frames: [{ path: "a.png", holdFrames: 1.5 }] })).rejects.toThrow("positive integer");
  await expect(stitchFramesToVideo({ ...base, frames: [{ path: "a.png", holdFrames: 100_000 }, "b.png"] })).rejects.toThrow("output frames");
  await expect(stitchFramesToVideo({ ...base, frames: [{ path: "https://example.test/img.png", holdFrames: 4 }] })).rejects.toThrow("local frame");

  await expect(stitchFramesToVideo({ ...base, width: 63 })).rejects.toThrow("even dimensions");
  await expect(stitchFramesToVideo({ ...base, width: 63, pixelFormat: "yuv422p" })).rejects.toThrow("even width");
  await expect(stitchFramesToVideo({ ...base, pixelFormat: "yuv444p10le" as never })).rejects.toThrow("opaque H.264");
  await expect(stitchFramesToVideo({ ...base, fps: 240.1 })).rejects.toThrow("integer fps");
  for (const fps of ["29.97", "1/0", "29970/1000", " 30000/1001", "30000/1001,format=yuv444p"]) {
    await expect(stitchFramesToVideo({ ...base, fps: fps as never })).rejects.toThrow("integer fps");
  }
  await expect(stitchFramesToVideo({ ...base, outputLocation: "unused.webm" })).rejects.toThrow("local .mp4");
  await expect(stitchFramesToVideo({ ...base, cancelSignal: new AbortController().signal,
    signal: new AbortController().signal })).rejects.toThrow("not both");
  const unsupported = { ...base, assetsInfo: {} };
  await expect(stitchFramesToVideo(unsupported)).rejects.toThrow("option: assetsInfo");
  const cancelled = makeCancelSignal();
  cancelled.cancel();
  await expect(stitchFramesToVideo({ ...base, cancelSignal: cancelled.cancelSignal })).rejects.toThrow("cancelled");
});

test.skipIf(!ffmpegAvailable)("PNG stitch respects explicit order, retains constant timestamps and composites alpha onto black", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-test-"));
  try {
    const red = join(dir, "b 赤 [1] %.png");
    const blue = join(dir, "a 青 [2].png");
    makeFrame(red, "red@0.5", undefined, true);
    makeFrame(blue, "blue", undefined, true);
    const frames = [red, blue, red] as const;
    const mp4 = join(dir, "movie.mp4");
    expect(await stitchFramesToVideo({ ...size, frames, outputLocation: mp4 })).toBeNull();
    const inMemory = await stitchFramesToVideo({ ...size, frames, outputLocation: null });
    expect(inMemory.equals(await readFile(mp4))).toBe(true);
    const decoded = readVideo(mp4);
    expect(decoded.length).toBe(frameBytes * 3);
    for (const index of [0, 2]) {
      const [r, g, b] = decoded.subarray(frameBytes * index, frameBytes * index + 3);
      expect(r).toBeGreaterThan(115);
      expect(r).toBeLessThan(140);
      expect(g! + b!).toBeLessThan(10);
    }
    expect(decoded[frameBytes + 2]).toBeGreaterThan(240);
    const timeline = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", mp4).toString());
    const timestamps = timeline.frames.map((f: { best_effort_timestamp_time: string }) => Number(f.best_effort_timestamp_time));
    expect(timestamps).toHaveLength(3);
    for (const [index, pts] of timestamps.entries()) expect(pts).toBeCloseTo(index / size.fps, 5);
    expect((await readdir(dir)).sort()).toEqual(["a 青 [2].png", "b 赤 [1] %.png", "movie.mp4"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("exact NTSC stitch preserves pixels, 1001-tick frames, chapters and AAC", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-ntsc-"));
  try {
    const red = join(dir, "red.png"), blue = join(dir, "blue.png"), wav = join(dir, "tone.wav");
    makeFrame(red, "red@0.6", undefined, true);
    makeFrame(blue, "blue", undefined, true);
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.15",
      "-c:a", "pcm_s16le", wav);
    const probe = (path: string, args: string[]) => JSON.parse(command(ffprobe, "-v", "error", ...args, "-of", "json", path).toString());
    const manifest = join(dir, "stills.json"), srt = join(dir, "subtitles.srt");
    await writeFile(srt, "1\n00:00:00,100 --> 00:00:02,000\ncaption\n");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    for (const fps of ["24000/1001", "30000/1001", "60000/1001"] as const) {
      const num = Number(fps.split("/")[0]);
      const out = join(dir, "m-" + num + ".mp4"), dense = join(dir, "d-" + num + ".mp4");
      await writeFile(manifest, JSON.stringify({
        ...size, fps, frames: [{path: "red.png", holdFrames: 18}, {path: "blue.png", holdFrames: 5}],
        chapters: [{startFrame: 0, title: "one"}, {startFrame: 18, title: "two"}], backgroundColor: "#ffffff",
      }));
      const result = JSON.parse(command(process.execPath, cli, "stitch-frames", manifest, "--out", out, "--audio-wav", wav,
        "--captions", srt, "--embed-captions", "eng").toString());
      expect(result.fps).toBe(fps);
      const m = probe(out, ["-count_frames", "-show_streams", "-show_chapters"]);
      const tracks = new Map<string, Record<string, unknown>>(m.streams.map((row: Record<string, unknown>) => [row.codec_type, row]));
      const video = tracks.get("video")!, audio = tracks.get("audio")!, captions = tracks.get("subtitle")!;
      expect(video.avg_frame_rate).toBe(fps);
      expect(video.time_base).toBe("1/" + num);
      expect(Number(video.duration_ts)).toBe(23 * 1001);
      expect(Number(video.nb_read_frames)).toBe(23);
      expect(Number(audio.duration_ts)).toBe(Math.round(23 * 1001 * 48000 / num));
      expect(Number(captions.duration)).toBeLessThanOrEqual(23 * 1001 / num);
      expect(Number(m.chapters[1].start_time)).toBeCloseTo(18 * 1001 / num, 4);
      const frames: string[] = [...Array(18).fill(red), ...Array(5).fill(blue)];
      await stitchFramesToVideo({ ...size, fps, frames, backgroundColor: "#ffffff", outputLocation: dense });
      expect(readVideo(out).equals(readVideo(dense))).toBe(true);
      const timestamps = probe(out, ["-select_streams", "v:0", "-show_frames", "-show_entries",
        "frame=best_effort_timestamp"]).frames.map((f: {best_effort_timestamp: number}) => f.best_effort_timestamp);
      expect(timestamps).toEqual(Array.from({length: 23}, (_, n) => 1001 * n));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpegAvailable)("chaptered 29fps stitch preserves full chroma, odd sizes and AAC timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-chroma-"));
  try {
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const paint = (name: string, width: number, height: number, phase = 0) => {
      const frame = join(dir, name);
      const bytes = Buffer.alloc(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        bytes[3 * i + ((i % width + phase) % 2 === 0 ? 0 : 2)] = 255;
      }
      const result = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", `${width}x${height}`, "-i", "pipe:0", "-frames:v", "1", "-threads", "1", frame], { stdin: bytes, stderr: "pipe" });
      if (!result.success) throw new Error(result.stderr.toString());
      return { frame, bytes };
    };
    const inspect = (path: string) => JSON.parse(command(ffprobe, "-v", "error", "-count_frames",
      "-show_streams", "-show_chapters", "-of", "json", path).toString());
    const even = paint("図版.png", 64, 36);
    const standard = join(dir, "standard.mp4"), full = join(dir, "full.mp4");
    const base = { width: 64, height: 36, fps: 24, frames: [even.frame], crf: 0 };
    await stitchFramesToVideo({ ...base, outputLocation: standard });
    await Bun.write(full, await stitchFramesToVideo({ ...base, pixelFormat: "yuv444p" }));
    expect(inspect(standard).streams[0].pix_fmt).toBe("yuv420p");
    expect(inspect(full).streams[0].pix_fmt).toBe("yuv444p");
    const error = (path: string) => {
      const actual = readVideo(path);
      expect(actual.length).toBe(even.bytes.length);
      return actual.reduce((sum, value, i) => sum + Math.abs(value - even.bytes[i]!), 0) / actual.length;
    };
    expect(error(full)).toBeLessThan(5);
    expect(error(standard)).toBeGreaterThan(25);
    const odd = paint("奇数.png", 65, 35).frame;
    const oddOut = join(dir, "odd.mp4");
    await stitchFramesToVideo({ width: 65, height: 35, fps: 29, frames: [odd], pixelFormat: "yuv444p", outputLocation: oddOut });
    expect(inspect(oddOut).streams[0]).toMatchObject({ pix_fmt: "yuv444p", width: 65, height: 35 });

    const first = paint("問題.png", 64, 35).frame, next = paint("答え.png", 64, 35, 1).frame;
    const manifest = join(dir, "cards.json"), output = join(dir, "復習.mp4"), wav = join(dir, "音声.wav");
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=490:sample_rate=24000:duration=2",
      "-c:a", "pcm_s16le", wav);
    await Bun.write(manifest, JSON.stringify({ width: 64, height: 35, fps: 29, crf: 0, pixelFormat: "yuv422p",
      frames: [{ path: "問題.png", holdFrames: 21 }, { path: "答え.png", holdFrames: 9 }],
      chapters: [{ startFrame: 0, title: "問題" }, { startFrame: 21, title: "答え" }] }));
    const run = (dest: string, ...extra: string[]) => command(process.execPath, cli, "stitch-frames", manifest,
      "--out", dest, "--audio-wav", wav, ...extra);
    expect(JSON.parse(run(output).toString())).toMatchObject({ frameCount: 30, fps: 29 });
    const info = inspect(output);
    expect(info.streams[0]).toMatchObject({ pix_fmt: "yuv422p", width: 64, height: 35, nb_read_frames: "30", avg_frame_rate: "29/1" });
    expect(info.streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", start_pts: 0, duration_ts: Math.round(48000 * 30 / 29) });
    expect(info.chapters.map((entry: { tags: { title: string } }) => entry.tags.title)).toEqual(["問題", "答え"]);
    expect(Number(info.chapters[1].start_time)).toBeCloseTo(21 / 29, 4);
    const over = join(dir, "override.mp4");
    run(over, "--pixel-format", "yuv444p");
    expect(inspect(over).streams[0].pix_fmt).toBe("yuv444p");
    expect((await readFile(first)).equals(await readFile(next))).toBe(false);
    const actual = readVideo(output), frameSize = 64 * 35 * 3;
    expect(actual.length).toBe(frameSize * 30);
    expect(actual[8 * 64 * 3]).toBeGreaterThan(80);
    expect(actual[20 * frameSize + 8 * 64 * 3]).toBe(actual[8 * 64 * 3]);
    expect([...actual.subarray(21 * frameSize + 8 * 64 * 3, 21 * frameSize + 8 * 64 * 3 + 3)])
      .not.toEqual([...actual.subarray(8 * 64 * 3, 8 * 64 * 3 + 3)]);
    const before = await readFile(output);
    const invalid = Bun.spawnSync([process.execPath, cli, "stitch-frames", manifest, "--out", output,
      "--pixel-format", "yuv420p", "--force"], { stdout: "pipe", stderr: "pipe" });
    expect(invalid.success).toBe(false);
    expect(invalid.stderr.toString()).toContain("even dimensions");
    expect((await readFile(output)).equals(before)).toBe(true);
    console.log("Chroma stitch: 4:4:4 preserves adjacent red/blue pixels, 65x35 needs no padding, and 29fps held frames, AAC and Japanese chapters survive 4:2:2");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("single images larger than the stdin pipe are not truncated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-pipe-"));
  try {
    const width = 384, height = 256;
    const bytes = Buffer.allocUnsafe(width * height * 3);
    let random = 0x3257facd;
    for (let i = 0; i < bytes.length; i++) {
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      bytes[i] = random & 255;
    }
    const frame = join(dir, "noise.png");
    const encoded = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", `${width}x${height}`, "-i", "pipe:0", "-frames:v", "1", "-threads", "1", frame],
    { stdin: bytes, stderr: "pipe", timeout: 10_000 });
    if (encoded.exitCode !== 0) throw new Error(encoded.stderr.toString());
    expect((await readFile(frame)).length).toBeGreaterThan(128 * 1024);
    const out = join(dir, "movie.mp4");
    await stitchFramesToVideo({ width, height, fps: 30, frames: [frame, frame, frame], outputLocation: out });
    expect(readVideo(out).length).toBe(bytes.length * 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable || !process.env.RENDRIX_ENGINE)(
  "JPEG renderFrames output can be stitched without re-running the composition",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-jpeg-"));
    try {
      const input = fileURLToPath(new URL("./fixtures/remotion-scope/color-bars.tsx", import.meta.url));
      const outputDir = join(dir, "frames");
      const seq = await renderFrames({ input, composition: { id: "ColorBars" }, renderer: "cpu", outputDir });
      const frames = (await readdir(outputDir)).sort().map(file => join(outputDir, file));
      expect(seq.frameCount).toBe(3);
      const outputLocation = join(dir, "preview.mp4");
      await stitchFramesToVideo({ width: 160, height: 64, fps: seq.fps, frames, imageFormat: "jpeg", outputLocation });
      const raw = readVideo(outputLocation);
      expect(raw.length).toBe(160 * 64 * 3 * 3);
      expect(raw.some(v => v > 230)).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20_000,
);

test.skipIf(!ffmpegAvailable || !process.env.RENDRIX_ENGINE)(
  "lossless WebP from renderFrames stitches like PNG, including transparent pixels and reordered frames",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-webp-native-"));
    try {
      const input = join(dir, "entry.jsx");
      await Bun.write(input, [
        'import {Composition, registerRoot, useCurrentFrame} from "remotion";',
        'const Scene = () => <div style={{width:32,height:48,backgroundColor:useCurrentFrame() ? "#0000ff" : "rgba(255,0,0,0.5)"}}/>;',
        'registerRoot(() => <Composition id="Frames" width={64} height={48} fps={24} durationInFrames={2} component={Scene}/>);',
      ].join("\n"));
      let png: Buffer | undefined;
      for (const format of ["png", "webp"] as const) {
        const outputDir = join(dir, format);
        const seq = await renderFrames({ input, composition: { id: "Frames" }, renderer: "cpu",
          outputDir, imageFormat: format, transparent: true });
        const [first, second] = (await readdir(outputDir)).sort().map(file => join(outputDir, file));
        expect(seq.frameCount).toBe(2);
        const outputLocation = join(dir, format + ".mp4");
        await stitchFramesToVideo({ ...size, frames: [second!, first!, second!], imageFormat: format, outputLocation });
        const raw = readVideo(outputLocation);
        expect(raw.length).toBe(frameBytes * 3);
        if (format === "png") {
          png = raw;
          const pixel = (frame: number, x: number) => raw.subarray(frame * frameBytes + (8 * 64 + x) * 3,
            frame * frameBytes + (8 * 64 + x) * 3 + 3);
          expect(pixel(0, 8)[2]).toBeGreaterThan(240);
          expect(pixel(1, 8)[0]).toBeGreaterThan(115);
          expect(pixel(1, 8)[0]).toBeLessThan(140);
          expect([...pixel(1, 48)]).toEqual([0, 0, 0]);
        } else {
          expect(raw.equals(png!)).toBe(true);
          const timeline = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
            "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", outputLocation).toString());
          expect(timeline.frames).toHaveLength(3);
          for (const [index, frame] of timeline.frames.entries())
            expect(Number(frame.best_effort_timestamp_time)).toBeCloseTo(index / size.fps, 5);
        }
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20_000,
);

test.skipIf(!ffmpegAvailable)("stitch supports static VP8/VP8X and rejects invalid WebP without replacing a verified MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-webp-validation-"));
  try {
    // Original test assets: 64×48 flat blue VP8 and translucent green VP8X + ALPH + VP8.
    const b = Buffer.from("UklGRk4AAABXRUJQVlA4IEIAAABQAwCdASpAADAAPpFIoEwlpCMiIqgAsBIJZwAAFCsf27U0mAD+9Vi///ucD//ZwP/9nA/jr/9eqWuTo/lpbBwAAAA=", "base64");
    const g = Buffer.from("UklGRn4AAABXRUJQVlA4WAoAAAAQAAAAPwAALwAAQUxQSBAAAAABB1DmiAgACeH/ejGi/6kfVlA4IEgAAAAwBACdASpAADAAPpFIoEwlpCMiIqgAsBIJZwDSJoB+AH4AABZviIPrGoAA/t7WP/6MFwHA99L//YzH7Rn+cSq5GSjeUPAAAAA=", "base64");
    const blue = join(dir, "blue.webp"), green = join(dir, "green.webp");
    await Bun.write(blue, b);
    await Bun.write(green, g);
    const outputLocation = join(dir, "out.mp4");
    const options = { ...size, imageFormat: "webp", outputLocation } as const;
    await stitchFramesToVideo({ ...options, frames: [blue, green, blue] });
    const raw = readVideo(outputLocation);
    expect(raw.length).toBe(3 * frameBytes);
    expect(raw[2]).toBeGreaterThan(240);
    expect(raw[frameBytes + 1]).toBeGreaterThan(170);
    expect(raw[frameBytes + 1]).toBeLessThan(225);
    expect(raw[frameBytes * 2 + 2]).toBeGreaterThan(240);
    const original = await readFile(outputLocation);
    const flagged = Buffer.from(g), mismatched = Buffer.from(g);
    flagged[20] = flagged[20]! | 2;
    mismatched[24] = 55;
    const animatedChunk = Buffer.concat([b, Buffer.from("414e494d06000000000000000000", "hex")]);
    animatedChunk.writeUInt32LE(animatedChunk.length - 8, 4);
    const bad = join(dir, "bad.webp");
    for (const [bytes, problem] of [[flagged, "Animated WebP"], [animatedChunk, "Animated WebP"],
      [mismatched, "canvas and picture dimensions"], [Buffer.concat([b, g]), "one complete static WebP"],
      [b.subarray(0, -1), "one complete static WebP"]] as const) {
      await Bun.write(bad, bytes);
      await expect(stitchFramesToVideo({ ...options, frames: [blue, bad], force: true })).rejects.toThrow(problem);
      expect(await readFile(outputLocation)).toEqual(original);
    }
    await expect(stitchFramesToVideo({ ...options, frames: [green], width: 32, force: true }))
      .rejects.toThrow("expected 32x48, got 64x48");
    expect(await readFile(outputLocation)).toEqual(original);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-stitch-"))).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("invalid/missing frames and no-clobber preserve an actual earlier MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-retry-"));
  try {
    const red = join(dir, "red.png");
    const wrong = join(dir, "wrong.png");
    const cut = join(dir, "cut.png");
    const out = join(dir, "output.mp4");
    makeFrame(red, "red");
    makeFrame(wrong, "blue", "32x32");
    await Bun.write(cut, (await readFile(red)).subarray(0, -6));
    await stitchFramesToVideo({ ...size, frames: [red], outputLocation: out });
    const before = await readFile(out);
    await expect(stitchFramesToVideo({ ...size, frames: [red], outputLocation: out })).rejects.toThrow("Output already exists");
    for (const [bad, detail] of [[wrong, "expected 64x48, got 32x32"], [cut, "complete PNG"], [join(dir, "missing"), "ENOENT"]]) {
      await expect(stitchFramesToVideo({ ...size, frames: [red, bad], outputLocation: out, force: true })).rejects.toThrow(detail);
      expect(await readFile(out)).toEqual(before);
    }
    expect((await readdir(dir)).sort()).toEqual(["cut.png", "output.mp4", "red.png", "wrong.png"]);
    await stitchFramesToVideo({ ...size, frames: [red, red], outputLocation: out, force: true });
    expect(readVideo(out).length).toBe(frameBytes * 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable || process.platform !== "linux")(
  "cancelling final verification kills the probe and does not replace the destination",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-cancel-"));
    const previous = process.env.RENDRIX_FFPROBE;
    const control = makeCancelSignal();
    let operation: Promise<unknown> | undefined;
    try {
      const frame = join(dir, "image.png");
      const outputLocation = join(dir, "out.mp4");
      const marker = join(dir, "probe.pid");
      makeFrame(frame, "red");
      await stitchFramesToVideo({ ...size, frames: [frame], outputLocation });
      const original = await readFile(outputLocation);
      const shim = join(dir, "ffprobe");
      await Bun.write(shim, `#!/bin/sh
printf '%s\\n' "$$" > "${marker}"
exec sleep 90
`);
      await chmod(shim, 0o755);
      process.env.RENDRIX_FFPROBE = shim;
      operation = stitchFramesToVideo({ ...size, frames: [frame, frame], outputLocation, force: true,
        cancelSignal: control.cancelSignal, timeoutMs: 8_000 }).then(() => null, error => error);
      const start = performance.now();
      while (!await Bun.file(marker).exists() && performance.now() - start < 5_000) await Bun.sleep(20);
      const pid = Number(await Bun.file(marker).text());
      expect(pid).toBeGreaterThan(1);
      control.cancel();
      expect(await operation).toBe(control.cancelSignal.reason);
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await readFile(outputLocation)).toEqual(original);
      expect((await readdir(dir)).some(file => file.startsWith(".rendrix-stitch-"))).toBe(false);
    } finally {
      control.cancel();
      await operation;
      if (previous === undefined) delete process.env.RENDRIX_FFPROBE;
      else process.env.RENDRIX_FFPROBE = previous;
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000,
);

test.skipIf(!ffmpegAvailable)("stitch pads/trims PCM16/24 narration WAV at seven input rates on the exact AAC clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-wav-"));
  try {
    const frame = join(dir, "source.png");
    makeFrame(frame, "blue");
    const options = { ...size, fps: 29, frames: Array.from({ length: 12 }, () => frame) };
    const want = Math.round(12 * 48_000 / 29);
    const silent = join(dir, "silent.mp4");
    await stitchFramesToVideo({ ...options, outputLocation: silent });
    const pixels = readVideo(silent);
    const rms = (data: Buffer, channel: number, start: number, end: number) => {
      let sum = 0;
      for (let sample = start; sample < end; sample++) sum += data.readFloatLE((sample * 2 + channel) * 4) ** 2;
      return Math.sqrt(sum / (end - start));
    };
    for (const [role, length, rate, padded, encoding] of [
      ["short", 0.10, 44100, true], ["long", 0.60, 44100, false],
      ["short-tts", 0.10, 24000, true], ["long-tts", 0.60, 24000, false],
      ["voice-16k", 0.10, 16000, true], ["voice-22k", 0.60, 22050, false],
      ["voice-32k", 0.10, 32000, true], ["studio-96k", 0.60, 96000, false], ["native-48k", 0.60, 48000, false],
      ["studio-24bit-short", 0.10, 48000, true, "pcm_s24le"],
      ["studio-24bit-long", 0.60, 96000, false, "pcm_s24le"],
    ] as const) {
      const audioWav = join(dir, role + " 左右.wav");
      command(ffmpeg, "-v", "error", "-f", "lavfi", "-i",
        `aevalsrc=0.55*sin(2*PI*440*t)|0.15*sin(2*PI*660*t):s=${rate}:d=${length}`, "-c:a", encoding ?? "pcm_s16le", audioWav);
      const movie = join(dir, role + ".mp4");
      if (padded) {
        await Bun.write(movie, await stitchFramesToVideo({ ...options, audioWav }));
      } else {
        expect(await stitchFramesToVideo({ ...options, audioWav, outputLocation: movie })).toBeNull();
      }
      const streams = JSON.parse(command(ffprobe, "-v", "error", "-show_entries",
        "stream=codec_name,start_pts,sample_rate,channels,time_base,duration_ts", "-of", "json", movie).toString()).streams;
      expect(streams).toMatchObject([{ codec_name: "h264", start_pts: 0 },
        { codec_name: "aac", channels: 2, sample_rate: "48000", time_base: "1/48000", start_pts: 0, duration_ts: want }]);
      expect(readVideo(movie)).toEqual(pixels);
      const wave = command(ffmpeg, "-v", "error", "-i", movie,
        "-map", "0:a:0", "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1");
      // AAC may expose final packet padding to a raw PCM decoder; verify the
      // muxed track duration above and evaluate signal only within it.
      expect(wave.length / 8).toBeGreaterThanOrEqual(want);
      const left = rms(wave, 0, 1200, 3200), right = rms(wave, 1, 1200, 3200);
      expect(left).toBeGreaterThan(0.32);
      expect(right).toBeGreaterThan(0.07);
      expect(left).toBeGreaterThan(right * 3);
      const nearEnd = rms(wave, 0, want - 4000, want - 2000);
      if (padded) expect(nearEnd).toBeLessThan(0.003);
      else expect(nearEnd).toBeGreaterThan(0.32);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!ffmpegAvailable)("stitch mono audio supports a single frame and rejects incompatible WAV without altering prior output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-mono-"));
  try {
    const frame = join(dir, "source.png");
    makeFrame(frame, "red");
    const audioWav = join(dir, "mono.wav");
    const badAudioWav = join(dir, "incompatible.wav");
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=0.05", "-c:a", "pcm_s16le", audioWav);
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=0.05", "-c:a", "pcm_f32le", badAudioWav);
    const movie = join(dir, "movie.mp4");
    const options = { ...size, fps: 240, frames: [frame], outputLocation: movie };
    await stitchFramesToVideo({ ...options, audioWav });
    const clock = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
      "stream=channels,sample_rate,start_pts,duration_ts", "-of", "json", movie).toString());
    expect(clock.streams).toMatchObject([{ channels: 2, sample_rate: "48000", start_pts: 0, duration_ts: 200 }]);
    const original = await readFile(movie);
    await expect(stitchFramesToVideo({ ...options, audioWav: badAudioWav, force: true })).rejects.toThrow("16- or 24-bit PCM WAV");
    await expect(stitchFramesToVideo({ ...options, audioWav: "https://example.test/clip.wav", force: true })).rejects.toThrow("local .wav");
    expect(await readFile(movie)).toEqual(original);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-stitch-"))).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("held stills preserve every frame and the exact WAV edit length, including through the CLI", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-holds-"));
  try {
    const redName = "問題 [1] %.png";
    const blueName = "解答 [2].png";
    const greenName = "区切り.png";
    const red = join(dir, redName);
    const blue = join(dir, blueName);
    const green = join(dir, greenName);
    for (const [file, color] of [[red, "red"], [blue, "blue"], [green, "lime"]] as const) makeFrame(file, color);
    const sound = join(dir, "声.wav");
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=22050:duration=0.10", "-c:a", "pcm_s16le", sound);
    const out = join(dir, "held.mp4");
    const legacy = join(dir, "legacy.mp4");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const manifest = join(dir, "cards.json");
    const config = { ...size, fps: 25, imageFormat: "png" as const };
    const spec = { ...config, frames: [{ path: redName, holdFrames: 7 }, greenName, { path: blueName, holdFrames: 3 }] };
    await writeFile(manifest, JSON.stringify(spec), "utf8");
    const run = (...extra: string[]) => Bun.spawnSync([process.execPath, cli, "stitch-frames", manifest, "--out", out, ...extra],
      { cwd: tmpdir(), stdout: "pipe", stderr: "pipe", timeout: 20_000 });
    const cmd = run("--audio-wav", sound);
    expect(cmd.stderr.toString()).toBe("");
    expect(cmd.exitCode).toBe(0);
    expect(JSON.parse(cmd.stdout.toString())).toEqual({ outputLocation: out, frameCount: 11, fps: 25 });
    const baselineFrames = [...Array<string>(7).fill(red), green, ...Array<string>(3).fill(blue)];
    await stitchFramesToVideo({ ...config, frames: baselineFrames, outputLocation: legacy, audioWav: sound });
    const expected = await readFile(legacy);
    expect((await readFile(out)).equals(expected)).toBe(true);
    const decoded = readVideo(out);
    expect(decoded.length).toBe(frameBytes * 11);
    for (let i = 0; i < 11; i++) {
      const sample = decoded.subarray(frameBytes * i, frameBytes * i + 3);
      expect(sample[i < 7 ? 0 : i === 7 ? 1 : 2]).toBeGreaterThan(240);
    }
    const probe = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "a:0",
      "-show_entries", "stream=duration_ts,time_base,start_pts,channels,sample_rate", "-of", "json", out).toString());
    expect(probe.streams).toEqual([{ duration_ts: 21_120, time_base: "1/48000", start_pts: 0, channels: 2, sample_rate: "48000" }]);
    const repeat = run();
    expect(repeat.exitCode).not.toBe(0);
    expect(repeat.stderr.toString()).toContain("Output already exists");
    await writeFile(manifest, JSON.stringify({ ...spec, frames: [{ path: "https://example.test/img.png", holdFrames: 7 }] }));
    const fail = run("--force");
    expect(fail.exitCode).not.toBe(0);
    expect(fail.stderr.toString()).toContain("local frame paths");
    expect((await readFile(out)).equals(expected)).toBe(true);
    expect((await readdir(dir)).filter(n => n.startsWith(".rendrix-stitch"))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 40_000);

test("stitch validates chapter frame indices, count and titles before opening inputs", async () => {
  const base = { ...size, frames: [{ path: "not-needed.png", holdFrames: 5 }] };
  const at = (startFrame: number, title = "Chapter") => ({ startFrame, title });
  for (const chapters of [[at(1)], [at(0), at(0)], [at(0), at(4), at(3)], [at(0), at(5)],
    [at(0), at(1.5)], [at(0), at(-1)]]) {
    await expect(stitchFramesToVideo({ ...base, chapters })).rejects.toThrow("startFrame");
  }
  for (const title of [" ", "Line 1\nLine 2", "Bad\0title", "Ends in \\", "古".repeat(86), "\ud800"]) {
    await expect(stitchFramesToVideo({ ...base, chapters: [at(0, title)] })).rejects.toThrow("UTF-8 title");
  }
  const chapters = Array.from({ length: 65 }, (_, n) => at(n));
  await expect(stitchFramesToVideo({ ...base, chapters })).rejects.toThrow("at most 64");
  const extra = { ...at(0), endFrame: 4 };
  await expect(stitchFramesToVideo({ ...base, chapters: [extra] })).rejects.toThrow("expected { startFrame, title }");
});

test.skipIf(!ffmpegAvailable)("chaptered 29fps MP4 preserves video and AAC packets and CLI names", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chaptered-stitch-"));
  try {
    const red = join(dir, "章 赤.png"), blue = join(dir, "章 青.png"), wav = join(dir, "mix.wav");
    makeFrame(red, "red");
    makeFrame(blue, "blue");
    command(ffmpeg, "-hide_banner", "-v", "error", "-f", "lavfi",
      "-i", "sine=frequency=440:sample_rate=24000:duration=0.3", "-ac", "1", "-c:a", "pcm_s16le", wav);
    const frames = [{ path: red, holdFrames: 6 }, { path: blue, holdFrames: 8 }];
    // The second marker starts inside a hold, not at an image-path boundary.
    const chapters = [
      { startFrame: 0, title: "第一章 #1; 用語=確認" },
      { startFrame: 4, title: "第二章 \\ 比較" },
      { startFrame: 6, title: "第三章 🎬" },
    ];
    const fps = 29;
    const base = { ...size, fps, frames };
    const probe = (path: string, ...args: string[]) =>
      JSON.parse(command(ffprobe, "-v", "error", ...args, "-of", "json", path).toString());
    for (const audioWav of [undefined, wav]) {
      const kind = audioWav ? "audio" : "silent";
      const plain = join(dir, kind + "-plain.mp4"), tagged = join(dir, kind + "-chapters.mp4");
      await stitchFramesToVideo({ ...base, audioWav, outputLocation: plain });
      const bytes = await stitchFramesToVideo({ ...base, audioWav, chapters, outputLocation: null });
      await writeFile(tagged, bytes);
      const subjects = probe(tagged, "-show_chapters").chapters as
        { start_time: string; end_time: string; tags: { title: string } }[];
      expect(subjects.map(ch => ch.tags.title)).toEqual(chapters.map(ch => ch.title));
      for (const [i, actual] of subjects.entries()) {
        expect(Number(actual.start_time)).toBeCloseTo(chapters[i]!.startFrame / fps, audioWav ? 4 : 3);
        expect(Number(actual.end_time)).toBeCloseTo((chapters[i + 1]?.startFrame ?? 14) / fps, audioWav ? 4 : 3);
      }
      for (const stream of audioWav ? ["v:0", "a:0"] : ["v:0"]) {
        const inspect = (path: string) => probe(path, "-select_streams", stream, "-show_packets", "-show_data_hash", "sha256",
          "-show_entries", "packet=pts,dts,duration,flags,data_hash").packets;
        const packets = inspect(plain);
        expect(packets.length).toBeGreaterThan(0);
        expect(inspect(tagged)).toEqual(packets);
      }
      if (audioWav) {
        const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
        const manifest = join(dir, "cards.json"), out = join(dir, "cli.mp4");
        const json = { ...base, frames: [
          { path: "章 赤.png", holdFrames: 6 }, { path: "章 青.png", holdFrames: 8 },
        ], chapters };
        await writeFile(manifest, JSON.stringify(json));
        command(process.execPath, cli, "stitch-frames", manifest, "--out", out, "--audio-wav", wav);
        expect((await readFile(out)).equals(bytes)).toBe(true);
        await writeFile(manifest, JSON.stringify({ ...json, chapters: [{ startFrame: 14, title: "invalid" }] }));
        const failure = Bun.spawnSync([process.execPath, cli, "stitch-frames", manifest, "--out", out, "--force"]);
        expect(failure.exitCode).not.toBe(0);
        expect(failure.stderr.toString()).toContain("startFrame");
        expect((await readFile(out)).equals(bytes)).toBe(true);
      }
    }
    expect((await readdir(dir)).filter(file => file.startsWith(".rendrix-stitch-"))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!ffmpegAvailable)("sparse holds preserve every encoded frame, audio and chapters for PNG and JPEG", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sparse-held-stills-"));
  try {
    const wav = join(dir, "sound.wav");
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=d=0.17:r=24000", "-c:a", "pcm_s16le", wav);
    for (const [imageFormat, fps] of [["png", 29], ["jpeg", 240]] as const) {
      const suffix = imageFormat === "jpeg" ? "jpg" : imageFormat;
      const files = ["red", "green", "blue"].map((color, i) => {
        const file = join(dir, color + "." + suffix);
        makeFrame(file, i === 0 && imageFormat !== "jpeg" ? color + "@0.37" : color, undefined, imageFormat !== "jpeg");
        return file;
      });
      const frames = [
        { path: files[0]!, holdFrames: 18 }, files[1]!, { path: files[2]!, holdFrames: 32 },
      ];
      const expanded = frames.flatMap(frame => typeof frame === "string" ? [frame] : Array(frame.holdFrames).fill(frame.path));
      const chapters = [{ startFrame: 0, title: "冒頭" }, { startFrame: 19, title: "後半" }];
      const opts = { ...size, fps, audioWav: wav, chapters, imageFormat };
      const expected = await stitchFramesToVideo({ ...opts, frames: expanded });
      expect((await stitchFramesToVideo({ ...opts, frames })).equals(expected)).toBe(true);
    }
    // FFmpeg can reset filter state on input pixel-format changes. Such a
    // mixed PNG sequence must take the same repeated-input path as before.
    const rgb = join(dir, "rgb.png");
    makeFrame(rgb, "yellow");
    const mixed = [join(dir, "red.png"), rgb, join(dir, "blue.png")];
    const comparison = await stitchFramesToVideo({ ...size, frames: [mixed[0]!, ...Array(25).fill(rgb), mixed[2]!] });
    expect((await stitchFramesToVideo({ ...size, frames: [mixed[0]!, { path: rgb, holdFrames: 25 }, mixed[2]!] }))
      .equals(comparison)).toBe(true);
    const bad = join(dir, "two-jpegs.jpg");
    const first = await readFile(join(dir, "red.jpg")), second = await readFile(join(dir, "green.jpg"));
    await writeFile(bad, Buffer.concat([first, second]));
    const out = join(dir, "untouched.mp4");
    const previous = await stitchFramesToVideo({ ...size, imageFormat: "jpeg", frames: [join(dir, "red.jpg")] });
    await writeFile(out, previous);
    await expect(stitchFramesToVideo({ ...size, imageFormat: "jpeg",
      frames: [{ path: bad, holdFrames: 40 }], outputLocation: out, force: true })).rejects.toThrow();
    expect((await readFile(out)).equals(previous)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!ffmpegAvailable)("sparse hold timing remains exact across hundreds of boundaries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-many-still-boundaries-"));
  try {
    const colors = ["red", "blue"].map(color => {
      const path = join(dir, color + ".png");
      makeFrame(path, color, "16x16", true);
      return path;
    });
    const frames = Array.from({ length: 301 }, (_, i) => ({
      path: colors[i % 2]!, holdFrames: 1 + (i * 7) % 5,
    }));
    const expanded = frames.flatMap(({ path, holdFrames }) => Array<string>(holdFrames).fill(path));
    const opts = { width: 16, height: 16, fps: 59 };
    const original = await stitchFramesToVideo({ ...opts, frames: expanded });
    expect((await stitchFramesToVideo({ ...opts, frames })).equals(original)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!ffmpegAvailable)("stitch embeds selectable Japanese captions without changing 29fps chapter or AAC timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-captions-"));
  try {
    const red = join(dir, "red.png"), blue = join(dir, "blue.png");
    makeFrame(red, "red"); makeFrame(blue, "blue");
    const manifest = join(dir, "cards.json"), audio = join(dir, "mix.wav");
    await writeFile(manifest, JSON.stringify({ ...size, fps: 29,
      frames: [{ path: "red.png", holdFrames: 29 }, { path: "blue.png", holdFrames: 12 }],
      chapters: [{ startFrame: 0, title: "問題" }, { startFrame: 29, title: "解答" }],
    }));
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=360:sample_rate=24000:duration=2",
      "-c:a", "pcm_s16le", audio);
    const vtt = join(dir, "lesson.vtt"), original = join(dir, "original.mp4"), output = join(dir, "with-captions.mp4");
    await writeFile(vtt, "WEBVTT\n\n00:00:00.200 --> 00:00:00.800\n問題を読む\n\n00:00:01.000 --> 00:00:02.000\n答えを読む\n");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const args = [process.execPath, cli, "stitch-frames", manifest, "--audio-wav", audio];
    command(...args, "--out", original);
    command(...args, "--out", output, "--captions", vtt, "--embed-captions", "jpn");
    const chapters = (path: string) => JSON.parse(command(ffprobe, "-v", "error",
      "-show_chapters", "-of", "json", path).toString()).chapters;
    expect(chapters(output)).toEqual(chapters(original));
    for (const selector of ["v:0", "a:0"]) {
      const packets = (path: string) => command(ffprobe, "-v", "error", "-select_streams", selector,
        "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash",
        "-of", "compact=p=0", path);
      expect(packets(output)).toEqual(packets(original));
    }
    expect(command(ffprobe, "-v", "error", "-select_streams", "s:0",
      "-show_entries", "stream_tags=language", "-of", "csv=p=0", output).toString().trim()).toBe("jpn");
    const srt = command(ffmpeg, "-v", "error", "-i", output, "-map", "0:s:0", "-f", "srt", "pipe:1").toString();
    expect(srt).toContain("00:00:00,200 --> 00:00:00,800\n問題を読む");
    expect(srt).toContain("00:00:01,000 --> 00:00:01,413\n答えを読む");

    const english = join(dir, "英語字幕.srt"), tracks = join(dir, "tracks.json"), bilingual = join(dir, "bilingual.mp4");
    await writeFile(english, "1\n00:00:00,890 --> 00:00:01,550\nRead the answer\n");
    await writeFile(tracks, JSON.stringify([
      { captionsFile: "lesson.vtt", language: "jpn" },
      { captionsFile: "英語字幕.srt", language: "eng" },
    ]));
    command(...args, "--out", bilingual, "--caption-manifest", tracks);
    expect(chapters(bilingual)).toEqual(chapters(original));
    expect(command(ffprobe, "-v", "error", "-select_streams", "s",
      "-show_entries", "stream_tags=language", "-of", "csv=p=0", bilingual).toString().trim().split(/\r?\n/u))
      .toEqual(["jpn", "eng"]);
    expect(command(ffmpeg, "-v", "error", "-i", bilingual, "-map", "0:s:0", "-f", "srt", "pipe:1").toString()).toBe(srt);
    expect(command(ffmpeg, "-v", "error", "-i", bilingual, "-map", "0:s:1", "-f", "srt", "pipe:1").toString())
      .toContain("00:00:00,890 --> 00:00:01,413\nRead the answer");
    for (const selector of ["v:0", "a:0"]) {
      const fingerprint = (path: string) => command(ffprobe, "-v", "error", "-select_streams", selector,
        "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash",
        "-of", "compact=p=0", path);
      expect(fingerprint(bilingual)).toEqual(fingerprint(original));
    }
    const intactDual = await readFile(bilingual);
    await writeFile(english, "1\n00:00:05,000 --> 00:00:06,000\nOut of range\n");
    expect(() => command(...args, "--out", bilingual, "--force", "--caption-manifest", tracks))
      .toThrow("No captions are inside the retained render frames for track 2 (eng)");
    expect(() => command(...args, "--out", bilingual, "--caption-manifest", tracks, "--captions", vtt, "--embed-captions", "jpn"))
      .toThrow("Choose either --caption-manifest");
    const captionTrack = { file: vtt, language: "jpn" };
    await expect(stitchFramesToVideo({ ...size, frames: [red], captionTrack, captionTracks: [captionTrack] }))
      .rejects.toThrow("Choose either captionTrack or captionTracks");
    expect(await readFile(bilingual)).toEqual(intactDual);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-stitch-"))).toBe(false);

    const silent = join(dir, "buffered.mp4");
    await writeFile(silent, await stitchFramesToVideo({ ...size, fps: 29,
      frames: [{ path: red, holdFrames: 41 }], captionTrack: { file: vtt, language: "jpn" },
    }));
    expect(command(ffprobe, "-v", "error", "-show_entries", "stream=codec_type",
      "-of", "csv=p=0", silent).toString().trim().split(/\r?\n/u)).toEqual(["video", "subtitle"]);

    const verified = await readFile(output);
    await writeFile(vtt, "WEBVTT\n\n00:00:05.000 --> 00:00:06.000\n映像の外\n");
    expect(() => command(...args, "--out", output, "--force", "--captions", vtt, "--embed-captions", "jpn"))
      .toThrow("No captions are inside");
    expect(() => command(...args, "--out", output, "--force", "--captions", vtt))
      .toThrow("Use --captions and --embed-captions together");
    expect(await readFile(output)).toEqual(verified);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!ffmpegAvailable || process.platform === "win32")("long homogeneous RGB PNG holds use timestamp scheduling and match expanded frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-rgb-holds-"));
  try {
    const red = join(dir, "red.png"), blue = join(dir, "blue.png");
    makeFrame(red, "red"); makeFrame(blue, "blue");
    expect((await readFile(red))[25]).toBe(2);
    expect((await readFile(blue))[25]).toBe(2);
    const mix = join(dir, "mix.wav");
    command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=d=2:r=24000", "-c:a", "pcm_s16le", mix);
    const manifest = join(dir, "cards.json"), log = join(dir, "ffmpeg-args.txt");
    const wrapper = join(dir, "check-ffmpeg.sh");
    await writeFile(wrapper, '#!/bin/sh\nprintf "%s\\n" "$@" > "$STITCH_FFMPEG_LOG"\nexec "$STITCH_REAL_FFMPEG" "$@"\n');
    await chmod(wrapper, 0o700);
    const base = { ...size, fps: 29, chapters: [{ startFrame: 0, title: "冒頭" }, { startFrame: 23, title: "後半" }] };
    const expanded = [...Array<string>(23).fill(red), ...Array<string>(37).fill(blue)];
    const held = [{ path: red, holdFrames: 23 }, { path: blue, holdFrames: 37 }];
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const outputs: Buffer[] = [];
    for (const [mode, frames] of [["expanded", expanded], ["held", held]] as const) {
      await writeFile(manifest, JSON.stringify({ ...base, frames }));
      const output = join(dir, mode + ".mp4");
      const child = Bun.spawnSync([process.execPath, cli, "stitch-frames", manifest, "--out", output, "--audio-wav", mix], {
        env: { ...process.env, RENDRIX_FFMPEG: wrapper, STITCH_REAL_FFMPEG: Bun.which(ffmpeg)!, STITCH_FFMPEG_LOG: log },
      });
      if (!child.success) throw new Error(child.stderr.toString());
      expect((await readFile(log, "utf8")).includes(",setpts=")).toBe(mode === "held");
      outputs.push(await readFile(output));
    }
    expect(outputs[0]!.equals(outputs[1]!)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!ffmpegAvailable || process.platform === "win32")("stitch keeps the previous MP4 if narration is resaved during export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-soundtrack-revision-"));
  try {
    const frame = join(dir, "card.png"), manifest = join(dir, "cards.json"), output = join(dir, "lesson.mp4");
    const audio = join(dir, "narration.wav"), replacement = join(dir, "edited.wav");
    makeFrame(frame, "red");
    await writeFile(manifest, JSON.stringify({ ...size, frames: [{ path: frame, holdFrames: 30 }] }));
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const args = [process.execPath, cli, "stitch-frames", manifest, "--out", output];
    command(...args);
    const previous = await readFile(output);
    const shim = join(dir, "resave.sh");
    // Run the real tool, then simulate saving a revised narration file using an atomic rename.
    await writeFile(shim, '#!/bin/sh\nset -e\n"$STITCH_REAL_TOOL" "$@"\nif [ -f "$STITCH_EDIT" ]; then mv -f "$STITCH_EDIT" "$STITCH_AUDIO"; fi\n');
    await chmod(shim, 0o700);
    for (const [flag, real] of [["RENDRIX_FFPROBE", ffprobe], ["RENDRIX_FFMPEG", ffmpeg]] as const) {
      for (const [file, freq] of [[audio, 440], [replacement, 880]] as const) {
        command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=d=1:r=24000:f=" + freq,
          "-c:a", "pcm_s16le", file);
      }
      const updated = await readFile(replacement);
      expect((await readFile(audio)).length).toBe(updated.length);
      const result = Bun.spawnSync([...args, "--audio-wav", audio, "--force"], { env: { ...process.env,
        [flag]: shim, STITCH_REAL_TOOL: Bun.which(real)!, STITCH_EDIT: replacement, STITCH_AUDIO: audio,
      } });
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("Soundtrack changed during stitching");
      expect((await readFile(audio)).equals(updated)).toBe(true);
      expect((await readFile(output)).equals(previous)).toBe(true);
      expect((await readdir(dir)).some(file => file.startsWith(".rendrix-stitch-"))).toBe(false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!ffmpegAvailable)("stitch optionally respects mixed JPEG EXIF orientation without changing frame holds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-oriented-jpeg-"));
  try {
    function source(width: number, height: number): Buffer {
      const rgb = Buffer.alloc(width * height * 3);
      const palette = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        rgb.set(palette[(x >= width / 2 ? 1 : 0) + (y >= height / 2 ? 2 : 0)]!, (width * y + x) * 3);
      }
      const result = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", `${width}x${height}`, "-i", "pipe:0", "-pix_fmt", "yuvj444p", "-threads", "1",
        "-q:v", "2", "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"],
      { stdin: rgb, stdout: "pipe", stderr: "pipe", timeout: 10_000 });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout;
    }

    const landscape = source(64, 48), portrait = source(48, 64);
    function tagged(jpeg: Buffer, value: number): Buffer {
      // APP1 Exif, little-endian TIFF, one SHORT orientation entry.
      const app = Buffer.from("ffe1002245786966000049492a0008000000010012010300010000000100000000000000", "hex");
      app.writeUInt16LE(value, 28);
      return Buffer.concat([jpeg.subarray(0, 2), app, jpeg.subarray(2)]);
    }
    const paths = [];
    for (let orientation = 1; orientation <= 8; orientation++) {
      const path = join(dir, `${orientation}.jpg`);
      await writeFile(path, tagged(orientation >= 5 ? portrait : landscape, orientation));
      paths.push(path);
    }
    const movie = join(dir, "photos.mp4");
    const manifest = join(dir, "photos.json");
    await writeFile(manifest, JSON.stringify({ ...size, imageFormat: "jpeg", pixelFormat: "yuv444p",
      frames: paths.map((path, i) => ({ path, holdFrames: i === 4 ? 2 : 1 })) }));
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    command(process.execPath, cli, "stitch-frames", manifest, "--out", movie, "--respect-jpeg-orientation");
    const decoded = readVideo(movie);
    expect(decoded.length).toBe(9 * frameBytes);
    // Expected corner sequence (TL,TR,BL,BR) from TIFF orientation.
    const expected = ["rgby", "gryb", "ybgr", "byrg", "rbgy", "bryg", "ygbr", "gyrb"];
    expected.splice(4, 0, expected[4]!);
    for (const [i, wanted] of expected.entries()) {
      const seen = [[16, 12], [48, 12], [16, 36], [48, 36]].map(([x, y]) => {
        const offset = i * frameBytes + (y! * size.width + x!) * 3;
        const [r, g, b] = decoded.subarray(offset, offset + 3);
        return r! > 160 ? (g! > 160 ? "y" : "r") : g! > 160 ? "g" : b! > 160 ? "b" : "?";
      }).join("");
      expect(seen).toBe(wanted);
    }

    // Existing behavior is unchanged unless requested; shape validation uses
    // displayed dimensions only when the option is on.
    const before = await readFile(movie);
    await expect(stitchFramesToVideo({ ...size, frames: [paths[0]!, paths[4]!],
      imageFormat: "jpeg", outputLocation: movie, force: true })).rejects.toThrow("frame 2: expected 64x48, got 48x64");
    expect(await readFile(movie)).toEqual(before);
    const concatenated = join(dir, "concatenated.jpg");
    await writeFile(concatenated, Buffer.concat([landscape, landscape]));
    await expect(stitchFramesToVideo({ ...size, imageFormat: "jpeg", frames: [paths[0]!, concatenated],
      respectJpegOrientation: true, outputLocation: movie, force: true })).rejects.toThrow("Invalid stitch frame 2");
    expect(await readFile(movie)).toEqual(before);
    await expect(stitchFramesToVideo({ ...size, frames: [paths[0]!], respectJpegOrientation: true }))
      .rejects.toThrow("requires JPEG input");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!ffmpegAvailable)("stitch PNG matte composites in RGB without shortening sparse holds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-matte-"));
  try {
    const red = join(dir, "half-red.png");
    const clear = join(dir, "clear.png");
    makeFrame(red, "red@0.5", undefined, true);
    makeFrame(clear, "yellow@0", undefined, true);
    const outputLocation = join(dir, "matte.mp4");
    await stitchFramesToVideo({ ...size, frames: [{ path: red, holdFrames: 19 }, { path: clear, holdFrames: 3 }],
      backgroundColor: "#FFFFFF", pixelFormat: "yuv444p", outputLocation });
    const decoded = readVideo(outputLocation);
    expect(decoded.length).toBe(22 * frameBytes);
    for (const i of [0, 18]) {
      const [r, g, b] = decoded.subarray(i * frameBytes, i * frameBytes + 3);
      expect(r!).toBeGreaterThan(239);
      for (const channel of [g!, b!]) {
        expect(channel).toBeGreaterThan(115);
        expect(channel).toBeLessThan(142);
      }
    }
    for (const i of [19, 21]) for (const channel of decoded.subarray(i * frameBytes, i * frameBytes + 3)) {
      expect(channel).toBeGreaterThan(245);
    }
    const timeline = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", outputLocation).toString());
    expect(timeline.frames).toHaveLength(22);
    for (const [i, pts] of timeline.frames.entries()) {
      expect(Number(pts.best_effort_timestamp_time)).toBeCloseTo(i / size.fps, 5);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test("stitch rejects non-opaque color syntax and JPEG matte options before reading frames", async () => {
  const base = { ...size, frames: ["unused.png"] };
  await expect(stitchFramesToVideo({ ...base, backgroundColor: "#ffffff00" })).rejects.toThrow("opaque #RRGGBB");
  await expect(stitchFramesToVideo({ ...base, backgroundColor: "white:duration=10" })).rejects.toThrow("opaque #RRGGBB");
  await expect(stitchFramesToVideo({ ...base, frames: ["unused.jpg"], imageFormat: "jpeg",
    backgroundColor: "#ffffff" })).rejects.toThrow("requires PNG or WebP");
});

test.skipIf(!ffmpegAvailable)("stitch CLI accepts a WebP matte from the manifest and a hex override", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-webp-matte-"));
  try {
    const png = join(dir, "transparent.png"), webp = join(dir, "transparent.webp");
    makeFrame(png, "yellow@0", undefined, true);
    command(ffmpeg, "-v", "error", "-i", png, "-c:v", "libwebp", "-lossless", "1", "-threads", "1", webp);
    const manifest = join(dir, "frames.json"), cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    await writeFile(manifest, JSON.stringify({ ...size, frames: ["transparent.webp"], imageFormat: "webp", backgroundColor: "#FF0000" }));
    const red = join(dir, "red.mp4"), blue = join(dir, "blue.mp4");
    command(process.execPath, cli, "stitch-frames", manifest, "--out", red);
    command(process.execPath, cli, "stitch-frames", manifest, "--out", blue, "--background-color", "#0000FF");
    for (const [file, hot] of [[red, 0], [blue, 2]] as const) {
      const rgb = readVideo(file);
      expect(rgb.length).toBe(frameBytes);
      expect(rgb[hot]!).toBeGreaterThan(242);
      expect(rgb[[0, 2].find(i => i !== hot)!]!).toBeLessThan(12);
      expect(rgb[1]!).toBeLessThan(12);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("lossless WebP holds match dense frames with and without a matte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-held-"));
  try {
    const webps: string[] = [];
    for (const [name, color] of [["red", "red@0.5"], ["blue", "blue@0.75"], ["opaque", "green"]] as const) {
      const png = join(dir, name + ".png"), webp = join(dir, name + ".webp");
      makeFrame(png, color, undefined, true);
      command(ffmpeg, "-v", "error", "-i", png, "-c:v", "libwebp", "-lossless", "1", "-threads", "1", webp);
      expect((await readFile(webp)).toString("ascii", 12, 16)).toBe("VP8L");
      webps.push(webp);
    }
    const [red, blue, opaque] = webps as [string, string, string];
    for (const [name, second, matte] of [["transparent", blue, undefined], ["matte", blue, "#ffe000"],
      ["mixed", opaque, "#ffe000"]] as const) {
      const sparse = join(dir, name + "-held.mp4"), dense = join(dir, name + "-dense.mp4");
      const a = { ...size, imageFormat: "webp" as const, backgroundColor: matte };
      await stitchFramesToVideo({ ...a, frames: [{ path: red, holdFrames: 15 }, { path: second, holdFrames: 8 }], outputLocation: sparse });
      await stitchFramesToVideo({ ...a, frames: [...Array(15).fill(red), ...Array(8).fill(second)], outputLocation: dense });
      const decoded = readVideo(sparse), baseline = readVideo(dense);
      expect(decoded.length).toBe(23 * frameBytes);
      expect(decoded.equals(baseline)).toBe(true);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);
