import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/hevc-mkv.jsx", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

async function run(args: string[]) {
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  return { stdout: Buffer.from(stdout), stderr, code };
}
async function checked(args: string[]) {
  const r = await run(args);
  if (r.code) throw new Error(r.stderr);
  return r.stdout;
}

test("AV1 refuses unsupported containers, pixel formats, audio and inconsistent rate controls", async () => {
  const common = { input, out: "unused.mp4", encoder: "libaom-av1" } as const;
  await expect(render({...common, out: "unused.mov"})).rejects.toThrow("AV1 requires a .mp4");
  await expect(render({...common, transparent: true})).rejects.toThrow("does not support transparency");
  await expect(render({...common, x264Preset: "slow"})).rejects.toThrow("does not accept an x264 preset");
  await expect(render({...common, crf: 64})).rejects.toThrow("0 to 63");
  for (const av1Preset of ["realtime", "fast", ""]) {
    await expect(render({...common, av1Preset} as never)).rejects.toThrow("requires quality, balanced or draft");
  }
  await expect(render({...common, encoder: "libx264", av1Preset: "balanced"})).rejects.toThrow("requires AV1 MP4");
  const notAv1 = {input, composition: {id: "HevcMkv"}, codec: "h264", av1Preset: "quality"} as const;
  await expect(renderMedia(notAv1)).rejects.toThrow("av1Preset requires codec av1");
  await expect(render({...common, audioCodec: "pcm-16"})).rejects.toThrow("must be aac");
  await expect(render({...common, videoBitrate: "1M", crf: 30})).rejects.toThrow("cannot be combined");
  await expect(render({...common, encodingMaxRate: "1M", encodingBufferSize: "2M"})).rejects.toThrow("require --video-bitrate");
  await expect(renderMedia({input, codec: "av1", composition: {id: "HevcMkv"},
    outputLocation: "unused.mov"})).rejects.toThrow("local .mp4, .mkv or .webm");
  await expect(renderMedia({input, codec: "av1", composition: {id: "HevcMkv"}, audioCodec: "opus"} as never))
    .rejects.toThrow("with Opus requires a local .mkv");
  await expect(render({...common, out: "unused.mkv", audioCodec: "aac"})).rejects.toThrow("pcm-16 or opus");
  await expect(render({...common, out: "unused.webm", audioCodec: "pcm-16"})).rejects.toThrow("must be opus");
  await expect(render({...common, out: "unused.webm", transparent: true})).rejects.toThrow("does not support transparency");
  await expect(renderMedia({input, codec: "av1", composition: {id: "HevcMkv"},
    outputLocation: "unused.webm", preferLossless: true})).rejects.toThrow("cannot prefer lossless audio");
  for (const [args, message] of [
    [["--pixel-format", "yuva420p"], "must be yuv420p"],
    [["--encoder", "libx264"], "conflicts"],
    [["--av1-preset", "fast"], "requires quality, balanced or draft"],
  ] as const) {
    const result = await run([process.execPath, cli, "render", input, "unused.mp4", "--codec", "av1", ...args]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
  }
});

test.skipIf(!engine)("AV1 CLI and Remotion-style API produce decodable av01 MP4 and timed AAC", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-av1-mp4-"));
  try {
    await checked([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    const cliOut = join(dir, "cli.MP4");
    const cliResult = await run([process.execPath, cli, "render", input, cliOut,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--public-dir", dir,
      "--codec", "av1", "--frames", "1-2,5-6", "--pixel-format", "yuv420p", "--video-bitrate", "350k",
      "--max-rate", "400k", "--buffer-size", "700k", "--gop", "1", "--audio-codec", "aac", "--av1-preset", "draft"]);
    if (cliResult.code) throw new Error(cliResult.stderr);
    expect(cliResult.stderr).toContain("AV1 preset: draft");
    const result = JSON.parse(cliResult.stdout.toString());
    expect(result.encoder).toBe("libaom-av1");
    expect(result.probe.streams[0]).toMatchObject({codec_name: "av1", codec_tag_string: "av01", pix_fmt: "yuv420p",
      width: 64, height: 64, nb_read_frames: "4", start_time: "0.000000"});
    expect(result.probe.streams[1]).toMatchObject({codec_name: "aac", sample_rate: "48000", channels: 2, start_time: "0.000000"});
    const apiOut = join(dir, "api.mp4");
    const api = await renderMedia({input, composition: {id: "HevcMkv"}, renderer: "cpu", publicDir: dir, codec: "av1",
      audioCodec: "aac", pixelFormat: "yuv420p", frameRange: [1, 6], crf: 30, gopSize: 1, av1Preset: "quality"});
    expect(api.buffer.subarray(4, 8).toString()).toBe("ftyp");
    await writeFile(apiOut, api.buffer);
    const inspect = async (path: string, white: boolean[], sampleCount: number) => {
      const data = JSON.parse((await checked([ffprobe, "-v", "error", "-count_frames", "-show_entries",
        "stream=codec_name,codec_tag_string,pix_fmt,nb_read_frames,width,height,channels,sample_rate,start_time,duration",
        "-of", "json", path])).toString());
      expect(data.streams[0]).toMatchObject({codec_name: "av1", codec_tag_string: "av01", pix_fmt: "yuv420p",
        width: 64, height: 64, nb_read_frames: String(white.length), start_time: "0.000000"});
      expect(data.streams[1]).toMatchObject({codec_name: "aac", sample_rate: "48000", channels: 2, start_time: "0.000000"});
      expect(Math.abs(Number(data.streams[1].duration) - sampleCount / 48000)).toBeLessThan(0.0011);
      const probe = JSON.parse((await checked([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
        "-show_entries", "frame=key_frame,best_effort_timestamp_time", "-of", "json", path])).toString());
      expect(probe.frames.map((f: {key_frame: number}) => f.key_frame)).toEqual(white.map(() => 1));
      for (const [i, f] of probe.frames.entries()) {
        expect(Math.abs(Number(f.best_effort_timestamp_time) - i / 30)).toBeLessThan(0.00001);
      }
      const rgb = await checked([ffmpeg, "-v", "error", "-i", path, "-an", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb.length).toBe(white.length * 64 * 64 * 3);
      expect(white.map((_, i) => rgb[i * 64 * 64 * 3]! > 127)).toEqual(white);
      const audio = await checked([ffmpeg, "-v", "error", "-i", path, "-vn", "-f", "s16le", "pipe:1"]);
      expect(audio.length / 4).toBeGreaterThanOrEqual(sampleCount);
      expect(audio.length / 4).toBeLessThan(sampleCount + 1024);
      let crossings = 0, squares = 0;
      for (let i = 1201; i < 5201; i++) {
        const value = audio.readInt16LE(i * 4);
        squares += value * value;
        if (value >= 0 && audio.readInt16LE((i - 1) * 4) < 0) crossings++;
      }
      expect(crossings).toBeGreaterThan(75);
      expect(crossings).toBeLessThan(85);
      expect(Math.sqrt(squares / 4000)).toBeGreaterThan(500);
    };
    await inspect(cliOut, [true, true, false, false], 6400);
    await inspect(apiOut, [true, true, true, false, false, false], 9600);
    const muted = join(dir, "muted.mp4");
    await writeFile(muted, "existing");
    await expect(renderMedia({input, composition: {id: "HevcMkv"}, publicDir: dir, codec: "av1",
      renderer: "cpu", outputLocation: muted, frameRange: 5, muted: true, overwrite: false}))
      .rejects.toThrow("Engine exited before completing render");
    expect(await readFile(muted, "utf8")).toBe("existing");
    const noAudio = await renderMedia({input, composition: {id: "HevcMkv"}, publicDir: dir, codec: "av1",
      renderer: "cpu", outputLocation: muted, frameRange: 5, muted: true});
    expect(noAudio.probe.streams).toHaveLength(1);
    expect(noAudio.probe.streams[0]).toMatchObject({codec_name: "av1", nb_read_frames: "1"});
    expect((await readdir(dir)).sort()).toEqual(["api.mp4", "cli.MP4", "muted.mp4", "tones.wav"]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 45000);


test.skipIf(!engine)("AV1 Matroska exports mapped Opus/PCM, exact cuts, and Rec.709 tags", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-av1-matroska-"));
  try {
    await checked([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    const opusOut = join(dir, "clip.MKV");
    const pcmOut = join(dir, "clip-pcm.mkv");
    const cut = (await checked([process.execPath, cli, "render", input, opusOut,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--public-dir", dir,
      "--codec", "av1", "--frames", "1-2,5-6", "--color-space", "bt709",
      "--video-bitrate", "350k", "--max-rate", "400k", "--buffer-size", "700k",
      "--gop", "1", "--audio-codec", "opus", "--audio-bitrate", "96k", "--av1-preset", "draft"])).toString();
    expect(JSON.parse(cut)).toMatchObject({ encoder: "libaom-av1", probe: { format: { format_name: "matroska,webm" } } });
    const pcm = await renderMedia({input, composition: {id: "HevcMkv"}, renderer: "cpu", publicDir: dir,
      codec: "av1", outputLocation: pcmOut, preferLossless: true, pixelFormat: "yuv420p",
      frameRange: [[1, 2], [5, 6]], gopSize: 1, av1Preset: "draft"});
    expect(pcm).toMatchObject({ contentType: "video/x-matroska", buffer: null });
    for (const [path, audioCodec] of [[opusOut, "opus"], [pcmOut, "pcm_s16le"]] as const) {
      const stats = JSON.parse((await checked([ffprobe, "-v", "error", "-count_frames", "-show_streams",
        "-show_format", "-of", "json", path])).toString());
      expect(stats.format.format_name).toBe("matroska,webm");
      expect(stats.streams[0]).toMatchObject({ codec_name: "av1", pix_fmt: "yuv420p", nb_read_frames: "4",
        width: 64, height: 64, r_frame_rate: "30/1" });
      expect(stats.streams[1]).toMatchObject({ codec_name: audioCodec, sample_rate: "48000", channels: 2 });
      if (audioCodec === "opus") expect(stats.streams[0]).toMatchObject({
        color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv",
      });
      const frames = JSON.parse((await checked([ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_frames", "-show_entries", "frame=key_frame,best_effort_timestamp_time", "-of", "json", path])).toString()).frames;
      for (const [i, frame] of frames.entries()) {
        expect(frame.key_frame).toBe(1);
        expect(Math.abs(Number(frame.best_effort_timestamp_time) - i / 30)).toBeLessThan(0.0011);
      }
      const rgb = await checked([ffmpeg, "-v", "error", "-i", path, "-an", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb.length).toBe(4 * 64 * 64 * 3);
      expect([0, 1, 2, 3].map(i => rgb[i * 64 * 64 * 3]! > 127)).toEqual([true, true, false, false]);
      const decoded = await checked([ffmpeg, "-v", "error", "-i", path, "-vn", "-f", "s16le", "pipe:1"]);
      expect(decoded.length).toBe(6_400 * 4);
      let crossings = 0;
      for (let s = 1201; s < 5201; s++) {
        if (decoded.readInt16LE(s * 4) >= 0 && decoded.readInt16LE((s - 1) * 4) < 0) crossings++;
      }
      expect(crossings).toBeGreaterThan(74);
      expect(crossings).toBeLessThan(86);
    }
    expect((await readdir(dir)).sort()).toEqual(["clip-pcm.mkv", "clip.MKV", "tones.wav"]);
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 45000);

test.skipIf(!engine)("AV1 WebM CLI and API preserve selected frames and a decodable Opus track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-av1-webm-"));
  try {
    await checked([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    const cliOut = join(dir, "review.webm");
    const apiOut = join(dir, "review-api.WEBM");
    const report = JSON.parse((await checked([process.execPath, cli, "render", input, cliOut,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--public-dir", dir,
      "--codec", "av1", "--frames", "1-2,5-6", "--color-space", "bt709", "--video-bitrate", "350k",
      "--max-rate", "400k", "--buffer-size", "700k", "--gop", "1", "--av1-preset", "draft", "--audio-bitrate", "96k"])).toString());
    expect(report.encoder).toBe("libaom-av1");
    const api = await renderMedia({input, composition: {id: "HevcMkv"}, renderer: "cpu", publicDir: dir,
      codec: "av1", outputLocation: apiOut, audioCodec: "opus", av1Preset: "draft",
      frameRange: [[1, 2], [5, 6]], gopSize: 1, pixelFormat: "yuv420p"});
    expect(api).toMatchObject({ contentType: "video/webm", buffer: null });
    for (const path of [cliOut, apiOut]) {
      // ffprobe uses a shared Matroska/WebM demuxer. Check the actual EBML DocType.
      const body = await readFile(path);
      expect(body.subarray(0, 64).includes(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]))).toBe(true);
      const stats = JSON.parse((await checked([ffprobe, "-v", "error", "-count_frames", "-show_streams",
        "-of", "json", path])).toString());
      expect(stats.streams).toHaveLength(2);
      expect(stats.streams[0]).toMatchObject({ codec_name: "av1", pix_fmt: "yuv420p",
        width: 64, height: 64, nb_read_frames: "4" });
      expect(stats.streams[1]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
      if (path === cliOut) expect(stats.streams[0]).toMatchObject({ color_space: "bt709", color_range: "tv",
        color_transfer: "bt709", color_primaries: "bt709" });
      const frames = JSON.parse((await checked([ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_frames", "-show_entries", "frame=key_frame,best_effort_timestamp_time", "-of", "json", path])).toString()).frames;
      const start = Number(frames[0].best_effort_timestamp_time);
      for (const [i, frame] of frames.entries()) {
        expect(frame.key_frame).toBe(1);
        expect(Math.abs(Number(frame.best_effort_timestamp_time) - start - i / 30)).toBeLessThan(0.0011);
      }
      const rgb = await checked([ffmpeg, "-v", "error", "-i", path, "-an", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      expect(rgb.length).toBe(4 * 64 * 64 * 3);
      expect([0, 1, 2, 3].map(i => rgb[i * 64 * 64 * 3]! > 127)).toEqual([true, true, false, false]);
      const decoded = await checked([ffmpeg, "-v", "error", "-i", path, "-vn", "-f", "s16le", "pipe:1"]);
      expect(decoded.length).toBe(6_400 * 4);
      let crossings = 0;
      for (let s = 1201; s < 5201; s++) {
        if (decoded.readInt16LE(s * 4) >= 0 && decoded.readInt16LE((s - 1) * 4) < 0) crossings++;
      }
      expect(crossings).toBeGreaterThan(74);
      expect(crossings).toBeLessThan(86);
    }
    expect((await readdir(dir)).sort()).toEqual(["review-api.WEBM", "review.webm", "tones.wav"]);
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 45000);

test("AV1 10-bit options reject alpha and incompatible encoders before rendering", async () => {
  const base = { input, out: "unused.mp4", av1PixelFormat: "yuv420p10le" } as const;
  await expect(render({ ...base, encoder: "libx264" })).rejects.toThrow("requires the libaom-av1 encoder");
  await expect(render({ ...base, encoder: "libaom-av1", transparent: true })).rejects.toThrow("does not support transparency");
  await expect(renderMedia({ input, composition: { id: "HevcMkv" }, codec: "av1",
    pixelFormat: "yuva420p" } as never)).rejects.toThrow("AV1 supports opaque pixelFormat");
});

test.skipIf(!engine)("AV1 10-bit CLI MP4 and API WebM decode on the requested clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-av1-ten-"));
  try {
    // The fixture resolves its asset before the export can mute the track.
    await checked([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=970:sample_rate=48000",
      "-af", "atrim=end_sample=12800", "-ac", "2", "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    const mp4 = join(dir, "ten.mp4");
    const webm = join(dir, "ten.webm");
    const mkv = join(dir, "ten.mkv");
    await checked([process.execPath, cli, "render", input, mp4,
      "--remotion-entry", "--composition", "HevcMkv", "--renderer", "cpu", "--public-dir", dir,
      "--codec", "av1", "--frames", "1-2,5-6", "--pixel-format", "yuv420p10le",
      "--av1-preset", "draft", "--muted", "--color-space", "bt709"]);
    const base = { input, composition: { id: "HevcMkv" }, publicDir: dir, codec: "av1",
      renderer: "cpu", pixelFormat: "yuv420p10le", av1Preset: "draft", muted: true,
      colorSpace: "bt709", frameRange: [[1, 2], [5, 6]] } as const;
    const buffer = await renderMedia(base);
    expect(buffer.contentType).toBe("video/mp4");
    const fromBuffer = join(dir, "buffer.mp4");
    await writeFile(fromBuffer, buffer.buffer);
    expect((await renderMedia({ ...base, outputLocation: webm })).contentType).toBe("video/webm");
    expect((await renderMedia({ ...base, outputLocation: mkv })).contentType).toBe("video/x-matroska");
    for (const out of [mp4, fromBuffer, webm, mkv]) {
      const data = JSON.parse((await checked([ffprobe, "-v", "error", "-count_frames", "-show_streams",
        "-of", "json", out])).toString());
      expect(data.streams).toHaveLength(1);
      expect(data.streams[0]).toMatchObject({ codec_name: "av1", profile: "Main",
        pix_fmt: "yuv420p10le", width: 64, height: 64, nb_read_frames: "4", r_frame_rate: "30/1",
        color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709" });
      if (out.endsWith(".mp4")) expect(data.streams[0].codec_tag_string).toBe("av01");
      const pixels = await checked([ffmpeg, "-v", "error", "-i", out, "-threads", "1",
        "-pix_fmt", "yuv420p10le", "-f", "rawvideo", "pipe:1"]);
      const stride = 64 * 64 * 3;
      expect(pixels).toHaveLength(4 * stride);
      expect([0, 1, 2, 3].map(i => pixels.readUInt16LE(i * stride) > 512))
        .toEqual([true, true, false, false]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);
