import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/h264-chroma.tsx", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

async function run(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [data, error, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  return { data, error, code };
}

async function output(command: string[]) {
  const r = await run(command);
  if (r.code !== 0) throw new Error(r.error);
  return r.data;
}

function invoke(...args: string[]) {
  return [process.execPath, cli, "render", input, ...args, "--renderer", "cpu"];
}

test.skipIf(!engine)("H.264 4:4:4 keeps adjacent colors at odd dimensions, with opt-in 4:2:2", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-avc-chroma-"));
  try {
    const full = join(root, "full.MP4");
    const sound = join(root, "tone.wav");
    await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000", "-t", "0.1", "-ac", "2", sound]);
    const raw = await output(invoke(full, "--codec", "h264", "--pixel-format", "yuv444p", "--width", "65", "--height", "33", "--crf", "0", "--audio-wav", sound));
    const report = JSON.parse(new TextDecoder().decode(raw));
    expect(report.encoder).toBe("libx264");
    expect(report.probe.streams[0]).toMatchObject({ codec_name: "h264", codec_tag_string: "avc1", pix_fmt: "yuv444p", width: 65, height: 33, nb_read_frames: "2" });
    expect(report.probe.streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", channels: 2 });
    const decoded = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", full, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]));
    expect(decoded.length).toBe(2 * 65 * 33 * 3);
    for (const x of [16, 17, 18, 19]) {
      const [r, g, b] = decoded.slice((65 * 10 + x) * 3, (65 * 10 + x) * 3 + 3);
      if (x % 2 === 0) {
        expect(r).toBeGreaterThan(235);
        expect(g + b).toBeLessThan(25);
      } else {
        expect(b).toBeGreaterThan(235);
        expect(r).toBeLessThan(15);
        expect(g).toBeGreaterThan(38);
      }
    }
    const half = await render({ input, out: join(root, "half.mp4"), avcChromaFormat: "yuv422p",
      configOverrides: { width: 64, height: 33 }, renderer: "cpu", frames: 1, muted: true });
    expect(half.probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv422p", width: 64, height: 33, nb_read_frames: "1" });
    expect((await readdir(root)).sort()).toEqual(["full.MP4", "half.mp4", "tone.wav"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("explicit --codec h264 retains the existing 4:2:0 default", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-avc-default-"));
  try {
    const first = join(root, "implicit.mp4");
    const second = join(root, "explicit.mp4");
    await output(invoke(first));
    await output(invoke(second, "--codec", "h264"));
    const probe = await output([ffprobe, "-v", "error", "-show_entries", "stream=codec_name,pix_fmt", "-of", "json", first]);
    expect(JSON.parse(new TextDecoder().decode(probe)).streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p" });
    expect(Buffer.from(await Bun.file(first).arrayBuffer()).equals(Buffer.from(await Bun.file(second).arrayBuffer()))).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("H.264 rejects ambiguous container, encoder and invalid 4:2:2 dimensions", async () => {
  for (const [out, args, message] of [
    ["bad.webm", ["--codec", "h264"], "requires a .mp4"],
    ["bad.mp4", ["--codec", "h264", "--encoder", "libx265"], "conflicts"],
    ["bad.mp4", ["--pixel-format", "yuv444p", "--encoder", "auto"], "requires the libx264"],
    ["bad.webm", ["--pixel-format", "yuv444p"], "requires opaque .mp4"],
    ["bad.mp4", ["--codec", "h264", "--pixel-format", "yuv422p", "--width", "65"], "requires even width"],
  ] as const) {
    const r = await run(invoke(out, ...args));
    expect(r.code).toBe(1);
    expect(r.error).toContain(message);
  }
});

const remotionInput = fileURLToPath(new URL("./fixtures/remotion-scope/h264-chroma.tsx", import.meta.url));
const adapter = { input: remotionInput, codec: "h264", renderer: "cpu", crf: 0 } as const;

test("renderMedia rejects H.264 alpha and unsupported H.264 pixel formats", async () => {
  for (const pixelFormat of ["yuva420p", "yuv420p10le", "rgb24"]) {
    await expect(renderMedia({ ...adapter, composition: { id: "Even" }, ...({ pixelFormat } as object) }))
      .rejects.toThrow("H.264 supports opaque pixelFormat yuv420p, yuv422p or yuv444p");
  }
});

test.skipIf(!engine)("renderMedia routes each H.264 chroma format through native MP4 encoding", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-media-h264-chroma-"));
  try {
    const full = join(root, "full.mp4");
    const report = await renderMedia({ ...adapter, composition: { id: "OddBoth" }, outputLocation: full, pixelFormat: "yuv444p" });
    expect(report.probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv444p", width: 65, height: 33, nb_read_frames: "2" });
    const decoded = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", full, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]));
    expect(decoded.length).toBe(2 * 65 * 33 * 3);
    const red = (65 * 10 + 16) * 3;
    expect(decoded[red]).toBeGreaterThan(235);
    expect(decoded[red + 5]).toBeGreaterThan(235);

    const result = await renderMedia({ ...adapter, composition: { id: "OddHeight" }, pixelFormat: "yuv422p" });
    const fromBuffer = join(root, "half.mp4");
    await Bun.write(fromBuffer, result.buffer);
    const probe = await output([ffprobe, "-v", "error", "-show_entries", "stream=codec_name,pix_fmt,width,height", "-of", "json", fromBuffer]);
    expect(JSON.parse(new TextDecoder().decode(probe)).streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv422p", width: 64, height: 33 });
    const defaultSettings = { ...adapter, composition: { id: "Even" } };
    const explicit = await renderMedia({ ...defaultSettings, pixelFormat: "yuv420p" });
    const implicit = await renderMedia(defaultSettings);
    expect(explicit.buffer.equals(implicit.buffer)).toBe(true);
    await expect(renderMedia({ ...adapter, composition: { id: "OddBoth" }, pixelFormat: "yuv422p" })).rejects.toThrow("requires even width");
    await expect(renderMedia({ ...adapter, composition: { id: "OddHeight" }, pixelFormat: "yuv420p" })).rejects.toThrow("requires even width and height");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test("MKV rejects an incompatible container, format or encoder", async () => {
  const wrongSuffix = await run(invoke("bad.mp4", "--codec", "h264-mkv"));
  expect(wrongSuffix.code).toBe(1);
  expect(wrongSuffix.error).toContain("requires a .mkv output filename");
  const hardware = await run(invoke("bad.mkv", "--encoder", "h264_nvenc"));
  expect(hardware.code).toBe(1);
  expect(hardware.error).toContain("MKV output requires libx264, libx265 or libaom-av1");
  const mkv = { input: remotionInput, composition: { id: "Even" }, codec: "h264-mkv" } as const;
  await expect(renderMedia({ ...mkv, outputLocation: "bad.mp4" })).rejects.toThrow("requires a local .mkv");
  for (const pixelFormat of ["yuva420p", "yuv420p10le"]) {
    await expect(renderMedia({ ...mkv, ...({ pixelFormat } as object) })).rejects.toThrow("H.264 supports opaque");
  }
  const alpha = await run(invoke("bad.mkv", "--pixel-format", "yuv444p", "--transparent"));
  expect(alpha.code).toBe(1);
  expect(alpha.error).toContain("--transparent conflicts");
  const oddWidth = await run(invoke("bad.mkv", "--pixel-format", "yuv422p", "--width", "65"));
  expect(oddWidth.code).toBe(1);
  expect(oddWidth.error).toContain("requires even width");
  await expect(renderMedia({ ...mkv, ...({ audioCodec: "aac" } as object) })).rejects.toThrow("must be pcm-16 or opus");
  await expect(renderMedia({ ...mkv, ...({ audioCodec: "mp3" } as object) })).rejects.toThrow("must be pcm-16 or opus");
  await expect(renderMedia({ ...mkv, ...({ audioBitrate: "96k" } as object) })).rejects.toThrow("requires compressed audio");
  await expect(renderMedia({ ...mkv, ...({ audioCodec: "opus", sampleRate: 44100 } as object) })).rejects.toThrow("44100 Hz requires AAC or MP3");
  const wrongRate = await run(invoke("bad.mkv", "--audio-codec", "opus", "--audio-bitrate", "513k"));
  expect(wrongRate.code).toBe(1);
  expect(wrongRate.error).toContain("requires 8k to 512k");
});

test.skipIf(!engine)("MKV 4:4:4 preserves thin color details with PCM; 4:2:2 supports buffer output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mkv-chroma-"));
  try {
    const full = join(dir, "full.mkv");
    const sound = join(dir, "tone.wav");
    await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000", "-t", "0.1", "-ac", "2", sound]);
    const result = await output(invoke(full, "--codec", "h264-mkv", "--pixel-format", "yuv444p",
      "--width", "65", "--height", "33", "--crf", "0", "--audio-wav", sound));
    const { probe } = JSON.parse(new TextDecoder().decode(result));
    expect(probe.format.format_name).toContain("matroska");
    expect(probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv444p", width: 65, height: 33, nb_read_frames: "2" });
    expect(probe.streams[1]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "48000", channels: 2 });
    const pcm = new Int16Array(await output([ffmpeg, "-v", "error", "-i", full, "-map", "0:a:0", "-f", "s16le", "pipe:1"]));
    expect(pcm.length).toBe(2 * Math.floor(2 * 48000 / 30));
    expect(pcm.some(value => Math.abs(value) > 500)).toBe(true);
    const rgb = new Uint8Array(await output([ffmpeg, "-v", "error", "-i", full, "-an", "-threads", "1",
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]));
    expect(rgb.length).toBe(2 * 65 * 33 * 3);
    const pixel = (65 * 10 + 16) * 3;
    expect(rgb[pixel]).toBeGreaterThan(235);
    expect(rgb[pixel + 2]).toBeLessThan(15);
    expect(rgb[pixel + 3]).toBeLessThan(15);
    expect(rgb[pixel + 5]).toBeGreaterThan(235);

    const { buffer } = await renderMedia({ ...adapter, codec: "h264-mkv",
      composition: { id: "OddHeight" }, pixelFormat: "yuv422p", frameRange: 0 });
    const half = join(dir, "half.mkv");
    await Bun.write(half, buffer);
    const halfProbe = await output([ffprobe, "-v", "error", "-count_frames",
      "-show_entries", "stream=codec_name,pix_fmt,width,height,nb_read_frames", "-of", "json", half]);
    expect(JSON.parse(new TextDecoder().decode(halfProbe)).streams).toEqual([
      { codec_name: "h264", pix_fmt: "yuv422p", width: 64, height: 33, nb_read_frames: "1" },
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("H.264 MKV exports and decodes native frames, stereo PCM and metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-h264-mkv-"));
  try {
    const wav = join(root, "sound.wav");
    const file = join(root, "movie.mkv");
    await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=420:sample_rate=48000", "-t", "0.2", "-ac", "2", wav]);
    const actual = await output(invoke(file, "--codec", "h264-mkv", "--audio-wav", wav, "--fps", "29", "--metadata", "title=字幕つき"));
    const report = JSON.parse(new TextDecoder().decode(actual));
    expect(report.encoder).toBe("libx264");
    expect(report.probe.format.format_name).toContain("matroska");
    const tags = Object.fromEntries(Object.entries(report.probe.format.tags).map(([k, v]) => [k.toLowerCase(), v]));
    expect(tags.title).toBe("字幕つき");
    expect(report.probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p", nb_read_frames: "2" });
    expect(report.probe.streams[1]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "48000", channels: 2, start_time: "0.000000" });
    const pcm = new Int16Array(await output([ffmpeg, "-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "pipe:1"]));
    expect(pcm.length).toBe(2 * Math.floor(2 * 48000 / 29));
    expect(pcm.some(x => Math.abs(x) > 500)).toBe(true);

    const silent = await renderMedia({ ...adapter, codec: "h264-mkv", composition: { id: "Even" }, frameRange: 1 });
    expect(silent.buffer.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
    const bytes = join(root, "buffer.mkv");
    await Bun.write(bytes, silent.buffer);
    const decoded = await output([ffmpeg, "-v", "error", "-i", bytes, "-map", "0:v:0", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
    expect(decoded.byteLength).toBe(64 * 32 * 4);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("H.264 MKV with Opus preserves cut video timestamps and decoded audio sample count", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-mkv-opus-"));
  try {
    const wav = join(root, "tone.wav");
    const file = join(root, "cut.mkv");
    const lossless = join(root, "cut-pcm.mkv");
    const setup = ["--audio-wav", wav, "--fps", "29", "--duration", "8", "--frames", "0-2,4-7"];
    await output([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=420:sample_rate=48000", "-t", "0.4", "-ac", "2", wav]);
    const actual = await output(invoke(file, ...setup, "--audio-codec", "opus", "--audio-bitrate", "96k"));
    await output(invoke(lossless, ...setup));
    const report = JSON.parse(new TextDecoder().decode(actual));
    expect(report.probe.streams[0]).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p", nb_read_frames: "7" });
    expect(report.probe.streams[1]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
    // Opus pre-skip can give the stream a negative start_time in ffprobe.
    // Compare the actual H.264 presentation timestamps, not that container-level estimate.
    const videoPts = async (path: string) => {
      const probe = await output([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "packet=pts_time", "-of", "json", path]);
      const packets = JSON.parse(new TextDecoder().decode(probe)).packets as Array<{ pts_time: string }>;
      return packets.map(({ pts_time }) => Number(pts_time)).sort((a, b) => a - b);
    };
    const pts = await videoPts(file);
    expect(pts).toHaveLength(7);
    expect(pts[0]).toBe(0);
    expect(pts).toEqual(await videoPts(lossless));

    const pcm = new Int16Array(await output([ffmpeg, "-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "pipe:1"]));
    expect(pcm.length).toBe(2 * Math.floor(7 * 48000 / 29));
    expect(pcm.subarray(0, 512).some(v => Math.abs(v) > 500)).toBe(true);
    expect(pcm.subarray(-512).some(v => Math.abs(v) > 500)).toBe(true);

    const mkv = await renderMedia({ input: remotionInput, composition: { id: "Even" }, renderer: "cpu",
      codec: "h264-mkv", audioCodec: "opus", sampleRate: 48000, enforceAudioTrack: true, frameRange: 0 });
    expect(mkv.buffer.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
    const adapterFile = join(root, "adapter.mkv");
    await Bun.write(adapterFile, mkv.buffer);
    const audio = await output([ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
      "stream=codec_name,sample_rate,channels", "-of", "json", adapterFile]);
    expect(JSON.parse(new TextDecoder().decode(audio)).streams[0]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
    expect(await videoPts(adapterFile)).toEqual([0]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("renderMedia starts once before progress using the final frame selection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-start-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/render-media.jsx", import.meta.url));
  const options = { input, composition: { id: "Native" }, renderer: "cpu" } as const;
  const path = join(dir, "result.mp4");
  try {
    const events: string[] = [];
    const binary = await renderMedia({ ...options, codec: "h264", frameRange: [[0, 0], [3, null]],
      onStart(data) {
        expect(data).toEqual({ frameCount: 3, parallelEncoding: true, resolvedConcurrency: 1 });
        events.push("start");
      },
      onProgress() { events.push("progress"); },
    });
    expect(binary.buffer.toString("ascii", 4, 8)).toBe("ftyp");
    expect(events).toEqual(["start", "progress", "progress", "progress", "progress"]);

    const observed: number[] = [];
    for (const format of [{ codec: "wav", frameRange: [0, 1] }, { codec: "gif", frameRange: [0, 4], everyNthFrame: 2 }] as const) {
      const { buffer } = await renderMedia({ ...options, ...format, onStart(data) {
        expect(data).toMatchObject({ parallelEncoding: false, resolvedConcurrency: 1 });
        observed.push(data.frameCount);
      } });
      expect(buffer.subarray(0, 3).toString("ascii")).toBe(format.codec === "gif" ? "GIF" : "RIF");
    }
    expect(observed).toEqual([2, 3]);

    const controller = new AbortController();
    let started = 0;
    const stop = new Error("stopped before first frame");
    await expect(renderMedia({ ...options, codec: "h264", outputLocation: path, signal: controller.signal,
      onStart() { started++; controller.abort(stop); },
      onProgress() { throw new Error("unexpected progress"); },
    })).rejects.toThrow("stopped before first frame");
    expect(started).toBe(1);
    expect(await readdir(dir)).toEqual([]);
    await expect(renderMedia({ ...options, codec: "h264", outputLocation: path, frameRange: 99,
      onStart() { started++; },
    })).rejects.toThrow("inside the composition");
    expect(started).toBe(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
