import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
const source = ["--remotion-entry", "--composition", "Overlay", "--renderer", "cpu", "--width", "64", "--height", "64"];

async function run(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, error, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  return { stdout, error, code };
}

test.skipIf(!engine)("CLI H.265 produces a decodable 10-bit hvc1 MP4 with AAC", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-hevc-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const sound = join(root, "tone.wav");
    const generated = await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=900:sample_rate=48000", "-t", "0.1", "-ac", "2", sound]);
    if (generated.code) throw new Error(generated.error);
    const out = join(root, "ten.MP4");
    const result = await run([process.execPath, cli, "render", input, out, ...source,
      "--codec", "h265", "--pixel-format", "yuv420p10le", "--crf", "18", "--audio-wav", sound]);
    if (result.code) throw new Error(result.error);
    const meta = JSON.parse(new TextDecoder().decode(result.stdout));
    expect(meta.encoder).toBe("libx265");
    const [video, audio] = meta.probe.streams;
    expect(video.codec_name).toBe("hevc");
    expect(video.codec_tag_string).toBe("hvc1");
    expect(video.pix_fmt).toBe("yuv420p10le");
    expect(video.nb_read_frames).toBe("2");
    expect(audio.codec_name).toBe("aac");
    expect(audio.sample_rate).toBe("48000");
    expect(audio.channels).toBe(2);
    const decoded = await run([ffmpeg, "-v", "error", "-i", out, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
    if (decoded.code) throw new Error(decoded.error);
    const pixels = new Uint8Array(decoded.stdout);
    expect(pixels.length).toBe(2 * video.width * video.height * 4);
    const rgb = (f: number, x: number, y: number) => pixels.slice(((f * video.height + y) * video.width + x) * 4, ((f * video.height + y) * video.width + x) * 4 + 3);
    const [r, g, b] = rgb(0, 6, 6);
    const [r2, g2, b2] = rgb(1, 22, 6);
    expect(r).toBeGreaterThan(Math.max(g, b) + 70);
    expect(b2).toBeGreaterThan(Math.max(r2, g2) + 70);

    const api = await render({ input, out: join(root, "eight.mp4"), encoder: "libx265", renderer: "cpu",
      remotionEntry: true, composition: "Overlay", frames: 1, configOverrides: { width: 64, height: 64 },
      muted: true, audioWav: join(root, "must-not-open.wav") });
    expect(api.probe.streams).toHaveLength(1);
    expect(api.probe.streams[0].pix_fmt).toBe("yuv420p");
    expect(api.probe.streams[0].codec_tag_string).toBe("hvc1");
    expect((await readdir(root)).sort()).toEqual(["eight.mp4", "ten.MP4", "tone.wav"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("CLI and Remotion-style API export HEVC MKV cuts with exact PCM and zero-origin video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-hevc-mkv-"));
  const source = fileURLToPath(new URL("./fixtures/remotion-scope/hevc-mkv.jsx", import.meta.url));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const exec = async (args: string[]) => {
    const result = await run(args);
    if (result.code) throw new Error(result.error);
    return Buffer.from(result.stdout);
  };
  try {
    const wav = join(dir, "tones.wav");
    await exec([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", wav]);
    const pcm = await exec([ffmpeg, "-v", "error", "-i", wav, "-f", "s16le", "pipe:1"]);
    const stride = 1600 * 4; // 48 kHz stereo PCM16 at 30 fps.
    const expectedPcm = Buffer.concat([pcm.subarray(stride, 3 * stride), pcm.subarray(5 * stride, 7 * stride)]);
    expect(expectedPcm.length).toBe(6400 * 4);
    const eight = join(dir, "eight.MKV"), ten = join(dir, "ten.mkv");
    const opts = { input: source, composition: { id: "HevcMkv" }, codec: "h265", renderer: "cpu",
      publicDir: dir, frameRange: [[1, 2], [5, 6]] } as const;
    const eightData = await renderMedia({ ...opts, outputLocation: eight, audioCodec: "pcm-16" });
    const tenData = JSON.parse((await exec([process.execPath, cli, "render", source, ten,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--codec", "h265",
      "--public-dir", dir, "--frames", "1-2,5-6", "--pixel-format", "yuv420p10le",
      "--video-bitrate", "350k", "--gop", "1"])).toString());
    for (const [path, report, fmt] of [[eight, eightData, "yuv420p"], [ten, tenData, "yuv420p10le"]] as const) {
      expect(report.encoder).toBe("libx265");
      expect(report.probe.format.format_name).toContain("matroska");
      expect(report.probe.streams[0]).toMatchObject({ codec_name: "hevc", pix_fmt: fmt,
        start_time: "0.000000", nb_read_frames: "4" });
      expect(report.probe.streams[1]).toMatchObject({ codec_name: "pcm_s16le",
        sample_rate: "48000", channels: 2, start_time: "0.000000" });
      const audio = await exec([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
      expect(audio).toEqual(expectedPcm);
      const rgb = await exec([ffmpeg, "-v", "error", "-i", path, "-an", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb.length).toBe(4 * 64 * 64 * 3);
      expect([0, 1, 2, 3].map(i => rgb[i * 64 * 64 * 3]! > 127)).toEqual([true, true, false, false]);
    }
    const coded = (await readFile(ten)).toString("latin1");
    expect(coded).toContain("rc=abr");
    expect(coded).toMatch(/bitrate=350\b/);
    const probe = JSON.parse((await exec([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=key_frame,best_effort_timestamp_time", "-of", "json", ten])).toString());
    expect(probe.frames.map((f: { key_frame: number }) => f.key_frame)).toEqual([1, 1, 1, 1]);
    expect(probe.frames.map((f: { best_effort_timestamp_time: string }) => f.best_effort_timestamp_time))
      .toEqual(["0.000000", "0.033000", "0.067000", "0.100000"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test.skipIf(!engine)("HEVC MKV Opus exports preserve the picture clock and exact decoded audio length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-hevc-opus-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/hevc-mkv.jsx", import.meta.url));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const exec = async (args: string[]) => {
    const result = await run(args);
    if (result.code) throw new Error(result.error);
    return Buffer.from(result.stdout);
  };
  try {
    await exec([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    const cliFile = join(dir, "cli.mkv"), apiFile = join(dir, "api.MKV");
    const cliReport = JSON.parse((await exec([process.execPath, cli, "render", input, cliFile,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--codec", "h265",
      "--public-dir", dir, "--frames", "1-2,5-6", "--pixel-format", "yuv420p10le",
      "--audio-codec", "opus", "--audio-bitrate", "96k"])).toString());
    const apiReport = await renderMedia({ input, composition: { id: "HevcMkv" }, codec: "h265", renderer: "cpu",
      publicDir: dir, outputLocation: apiFile, frameRange: [[1, 2], [5, 6]], audioCodec: "opus", sampleRate: 48000 });
    for (const [path, report, fmt] of [[cliFile, cliReport, "yuv420p10le"], [apiFile, apiReport, "yuv420p"]] as const) {
      expect(report.probe.format.format_name).toContain("matroska");
      expect(report.probe.streams[0]).toMatchObject({ codec_name: "hevc", pix_fmt: fmt, nb_read_frames: "4" });
      expect(report.probe.streams[1]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
      const packets = JSON.parse((await exec([ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "packet=pts_time", "-of", "json", path])).toString()).packets as Array<{ pts_time: string }>;
      expect(packets.map(({ pts_time }) => Number(pts_time)).sort((a, b) => a - b)).toEqual([0, 0.033, 0.067, 0.1]);
      const audio = await exec([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
      expect(audio.length).toBe(6400 * 4);
      const peak = (start: number, end: number) => {
        let level = 0;
        for (let i = start; i < end; i += 2) level = Math.max(level, Math.abs(audio.readInt16LE(i)));
        return level;
      };
      expect(peak(0, 1024)).toBeGreaterThan(500);
      expect(peak(audio.length - 1024, audio.length)).toBeGreaterThan(500);
      const rgb = await exec([ffmpeg, "-v", "error", "-i", path, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb.length).toBe(4 * 64 * 64 * 3);
      expect([0, 1, 2, 3].map(i => rgb[i * 64 * 64 * 3]! > 127)).toEqual([true, true, false, false]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);

test("HEVC adapter rejects Opus MP4 and implicit MP4 buffer before rendering", async () => {
  const options = { input, composition: { id: "Overlay" }, codec: "h265" } as const;
  await expect(renderMedia({ ...options, outputLocation: "bad.mp4", audioCodec: "opus" })).rejects.toThrow("requires a local .mkv");
  await expect(renderMedia({ ...options, ...({ audioCodec: "opus" } as object) })).rejects.toThrow("requires a local .mkv");
});

test("HEVC validates container, alpha, bit depth and encoder options", async () => {
  for (const [out, args, message] of [
    ["bad.webm", ["--codec", "h265"], "requires a .mp4"],
    ["bad.mp4", ["--codec", "h265", "--encoder", "libx264"], "conflicts"],
    ["bad.mp4", ["--codec", "h265", "--transparent"], "does not support transparency"],
    ["bad.mp4", ["--codec", "h265", "--pixel-format", "yuva420p"], "no alpha"],
    ["bad.mp4", ["--pixel-format", "yuv420p10le"], "requires --codec h265"],
    ["bad.mp4", ["--codec", "h265", "--x264-preset", "slow"], "does not accept an x264 preset"],
    ["bad.mp4", ["--codec", "h265", "--x265-preset", "draft"], "Invalid x265 preset"],
    ["bad.mp4", ["--codec", "h264", "--x265-preset", "slow"], "requires H.265 MP4 or MKV"],
    ["bad.mp4", ["--codec", "av1", "--x265-preset", "slow"], "requires H.265 MP4 or MKV"],
    ["bad.mp4", ["--codec", "h265", "--crf", "52"], "integer from 0 to 51"],
    ["bad.mkv", ["--codec", "h265", "--audio-codec", "aac"], "must be pcm-16 or opus"],
    ["bad.mp4", ["--codec", "h265", "--audio-codec", "opus"], "must be aac or pcm-16"],
    ["bad.mkv", ["--codec", "h265", "--audio-codec", "opus", "--sample-rate", "44100"], "44100 Hz requires AAC or MP3"],
    ["bad.mkv", ["--codec", "h265", "--audio-codec", "opus", "--audio-bitrate", "513k"], "requires 8k to 512k"],
    ["bad.mkv", ["--codec", "h265", "--sample-rate", "44100"], "44100 Hz requires AAC or MP3"],
    ["bad.mkv", ["--codec", "h265", "--audio-bitrate", "128k"], "requires compressed audio"],
    ["bad.mp4", ["--codec", "h265", "--width", "49"], "requires even width and height"],
    ["bad.mp4", ["--codec", "h265", "--height", "48"], "requires at least 64×64"],
  ] as const) {
    const r = await run([process.execPath, cli, "render", input, out, ...source, ...args]);
    expect(r.code).toBe(1);
    expect(r.error).toContain(message);
  }
});


test("x265 presets are not silently accepted by stills or other API codecs", async () => {
  const still = await run([process.execPath, cli, "still", input, "bad.png",
    "--remotion-entry", "--composition", "Overlay", "--x265-preset", "slow"]);
  expect(still.code).toBe(1);
  expect(still.error).toContain("--x265-preset requires H.265 video render");
  await expect(renderMedia({ input, composition: { id: "Overlay" }, codec: "h264",
    ...({ x265Preset: "slow" } as object) })).rejects.toThrow("x265Preset requires codec h265");
});

test.skipIf(!engine)("x265 presets reach the encoder in CLI MP4 and adapter MKV", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-hevc-preset-"));
  const params = async (file: string) => {
    const metadata = (await readFile(file)).toString("latin1");
    const lookahead = metadata.match(/\brc-lookahead=(\d+)/);
    if (!lookahead) throw new Error("Expected x265 encoding options in the coded file");
    return Number(lookahead[1]);
  };
  try {
    const baseline = join(dir, "baseline.mp4"), fast = join(dir, "fast.mp4"), slow = join(dir, "slow.mkv");
    for (const [out, extra] of [[baseline, []], [fast, ["--x265-preset", "ultrafast"]]] as const) {
      const result = await run([process.execPath, cli, "render", input, out, ...source,
        "--codec", "h265", "--muted", ...extra]);
      if (result.code) throw new Error(result.error);
      const video = JSON.parse(Buffer.from(result.stdout).toString()).probe.streams[0];
      expect(video).toMatchObject({ codec_name: "hevc", codec_tag_string: "hvc1",
        pix_fmt: "yuv420p", nb_read_frames: "2" });
    }
    const api = await renderMedia({ input, composition: { id: "Overlay" }, codec: "h265",
      renderer: "cpu", outputLocation: slow, muted: true, x265Preset: "slow",
      configOverrides: { width: 64, height: 64 } });
    expect(api.probe.streams[0]).toMatchObject({ codec_name: "hevc", pix_fmt: "yuv420p", nb_read_frames: "2" });
    const lookahead = await params(baseline);
    expect(await params(fast)).toBeLessThan(lookahead);
    expect(await params(slow)).toBeGreaterThan(lookahead);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
