import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "rendrix/render";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/color-bars.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const base = { input: fixture, composition: { id: "ColorBars" }, renderer: "cpu", imageFormat: "png" } as const;
const tags = { color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709", color_range: "tv" };
const rec709Samples = [[63, 102, 240], [173, 42, 26], [32, 240, 118], [235, 128, 128], [16, 128, 128]];
const rec601Luma = [81, 145, 41, 235, 16];

test("explicit BT.709 rejects unsupported encoders, HDR, alpha and nonvideo output", async () => {
  const native = { input: "missing.jsx", colorSpace: "bt709" } as const;
  for (const options of [
    { out: "unsupported.mp4", encoder: "auto" },
    { out: "unsupported.webm", encoder: "libaom-av1", transparent: true },
    { out: "unsupported.mp4", transparent: true },
    { out: "unsupported.webm", encoder: "libvpx-vp9", transparent: true },
    { out: "unsupported.webm", encoder: "libvpx" },
    { out: "unsupported.mov" },
    { out: "unsupported.wav" },
    { out: "unsupported.gif" },
  ] as const) {
    await expect(render({ ...native, ...options })).rejects.toThrow("opaque software H.264/H.265");
  }
  await expect(renderMedia({ ...base, input: "missing.jsx", codec: "vp9", outputLocation: "unsupported.webm",
    pixelFormat: "yuva420p", colorSpace: "bt709" })).rejects.toThrow("opaque software H.264/H.265");
  await expect(render({ ...native, out: "unsupported.mp4", ...({ colorSpace: "bt2020-ncl" } as object) }))
    .rejects.toThrow("default, bt601 or bt709");
  const result = Bun.spawnSync([process.execPath, cli, "still", "missing.jsx", "not.png", "--color-space", "bt709"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("only applies to rendrix render media exports");
});

function decode(path: string, pixelFormat: string) {
  const processResult = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", path,
    "-map", "0:v:0", "-pix_fmt", pixelFormat, "-threads", "1", "-f", "rawvideo", "pipe:1"]);
  if (processResult.exitCode !== 0) throw new Error(processResult.stderr.toString());
  return processResult.stdout;
}

function stream(path: string) {
  const result = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
    "-select_streams", "v:0", "-show_streams", "-of", "json", path]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString()).streams[0];
}

test.skipIf(!process.env.RENDRIX_ENGINE)("BT.709 H.264 CLI and buffered media convert the matrix and preserve default aliases", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-color-avc-"));
  try {
    const selected = join(dir, "tagged.mp4");
    const command = Bun.spawnSync([process.execPath, cli, "render", fixture, "ColorBars", selected,
      "--remotion-entry", "--renderer", "cpu", "--codec", "h264", "--color-space", "bt709",
      "--pixel-format", "yuv444p", "--crf", "0", "--muted"], { stderr: "pipe" });
    if (command.exitCode !== 0) throw new Error(command.stderr.toString());
    expect(stream(selected)).toMatchObject({ ...tags, codec_name: "h264", pix_fmt: "yuv444p", nb_frames: "3" });
    const rendered = decode(selected, "yuv444p");
    const pixels = 160 * 64;
    expect(rendered.length).toBe(3 * pixels * 3);
    const patches = (data: Buffer) => [16, 48, 80, 112, 144].map(x => [0, 1, 2].map(p => data[p * pixels + 32 * 160 + x]!));
    for (const [bar, channels] of patches(rendered).entries()) {
      for (const [plane, sample] of channels.entries()) expect(Math.abs(sample - rec709Samples[bar]![plane]!)).toBeLessThanOrEqual(2);
    }
    const opts = { ...base, codec: "h264", pixelFormat: "yuv444p", crf: 0, muted: true } as const;
    const buffered = await renderMedia({ ...opts, colorSpace: "bt709", outputLocation: null });
    const fromBuffer = join(dir, "buffer.mp4");
    await Bun.write(fromBuffer, buffered.buffer);
    expect(stream(fromBuffer)).toMatchObject(tags);
    expect(decode(fromBuffer, "yuv444p").equals(rendered)).toBe(true);

    const def = join(dir, "original.mp4");
    await renderMedia({ ...opts, outputLocation: def });
    const untagged = decode(def, "yuv444p");
    expect(stream(def).color_space).not.toBe("bt709");
    for (const [bar, [y]] of patches(untagged).entries()) expect(Math.abs(y! - rec601Luma[bar]!)).toBeLessThanOrEqual(2);
    expect(Math.abs(patches(rendered)[0]![0]! - patches(untagged)[0]![0]!)).toBeGreaterThanOrEqual(15);
    for (const [index, colorSpace] of ["default", "bt601", null].entries()) {
      const alias = join(dir, `alias-${index}.mp4`);
      await renderMedia({ ...opts, outputLocation: alias, colorSpace: colorSpace as "default" | "bt601" | null });
      expect(decode(alias, "yuv444p").equals(untagged)).toBe(true);
      expect(stream(alias).color_space).toBe(stream(def).color_space);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("BT.709 survives HEVC 10-bit MKV audio muxing and uses the limited matrix", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-color-hevc-"));
  try {
    const out = join(dir, "tagged.mkv");
    const audioWav = join(dir, "silence.wav");
    const wav = Buffer.alloc(44 + 14400 * 4);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
    wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
    await Bun.write(audioWav, wav);
    const result = await render({ input: fixture, composition: "ColorBars", renderer: "cpu", remotionEntry: true,
      out, encoder: "libx265", hevcPixelFormat: "yuv420p10le", colorSpace: "bt709", crf: 8, audioWav });
    expect(result.probe.streams).toMatchObject([
      { ...tags, codec_name: "hevc", pix_fmt: "yuv420p10le", nb_read_frames: "3" },
      { codec_name: "pcm_s16le", channels: 2, sample_rate: "48000" },
    ]);
    const decoded = decode(out, "yuv420p10le");
    expect(decoded.length).toBe(3 * 160 * 64 * 3);
    const luma = [16, 48, 80, 112, 144].map(x => decoded.readUInt16LE((32 * 160 + x) * 2));
    for (const [bar, sample] of luma.entries()) expect(Math.abs(sample - rec709Samples[bar]![0]! * 4)).toBeLessThanOrEqual(10);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("BT.709 media supports H.264 MKV and H.265 MP4 as well", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-color-containers-"));
  try {
    const mkv = join(dir, "avc.mkv");
    const mp4 = join(dir, "hevc.mp4");
    await renderMedia({ ...base, codec: "h264-mkv", outputLocation: mkv, colorSpace: "bt709", crf: 0, muted: true });
    await renderMedia({ ...base, codec: "h265", outputLocation: mp4, colorSpace: "bt709", crf: 8, muted: true });
    for (const [path, codec] of [[mkv, "h264"], [mp4, "hevc"]] as const) {
      expect(stream(path)).toMatchObject({ ...tags, codec_name: codec, pix_fmt: "yuv420p" });
      const decoded = decode(path, "yuv420p");
      expect(decoded.length).toBe(3 * 160 * 64 * 3 / 2);
      expect(Math.abs(decoded[32 * 160 + 16]! - 63)).toBeLessThanOrEqual(3);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("BT.709 AV1 MP4, AV1 WebM and VP9 WebM carry the right decoded colors after audio muxing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-color-av1-vp9-"));
  try {
    const av1 = join(dir, "rec709.mp4");
    const vp9 = join(dir, "rec709.webm");
    const av1Webm = join(dir, "av1-rec709.webm");
    const defaultVp9 = join(dir, "default.webm");
    const av1Run = Bun.spawnSync([process.execPath, cli, "render", fixture, "ColorBars", av1,
      "--remotion-entry", "--renderer", "cpu", "--codec", "av1", "--av1-preset", "draft",
      "--color-space", "bt709", "--crf", "10", "--enforce-audio-track"], { stdout: "pipe", stderr: "pipe" });
    if (av1Run.exitCode !== 0) throw new Error(av1Run.stderr.toString());
    expect(JSON.parse(av1Run.stdout.toString()).probe.streams).toMatchObject([
      { ...tags, codec_name: "av1", codec_tag_string: "av01", nb_read_frames: "3" },
      { codec_name: "aac", channels: 2, sample_rate: "48000" },
    ]);
    const av1WebmRender = await renderMedia({ ...base, codec: "av1", av1Preset: "draft", crf: 10,
      colorSpace: "bt709", enforceAudioTrack: true, outputLocation: av1Webm });
    expect(av1WebmRender.probe.streams).toMatchObject([
      { ...tags, codec_name: "av1", nb_read_frames: "3" },
      { codec_name: "opus", channels: 2, sample_rate: "48000" },
    ]);
    const webm = await renderMedia({ ...base, codec: "vp9", crf: 10,
      colorSpace: "bt709", enforceAudioTrack: true, outputLocation: null });
    await Bun.write(vp9, webm.buffer);
    const implicit = await render({ input: fixture, remotionEntry: true, composition: "ColorBars", out: defaultVp9,
      renderer: "cpu", crf: 10, colorSpace: "bt709", enforceAudioTrack: true });
    expect(implicit.probe.streams).toMatchObject([
      { ...tags, codec_name: "vp9", nb_read_frames: "3" },
      { codec_name: "opus", channels: 2, sample_rate: "48000" },
    ]);
    const pixels = 160 * 64;
    for (const [path, codec] of [[av1, "av1"], [av1Webm, "av1"], [vp9, "vp9"]] as const) {
      expect(stream(path)).toMatchObject({ ...tags, codec_name: codec, pix_fmt: "yuv420p" });
      const bytes = decode(path, "yuv420p");
      const stride = pixels * 3 / 2;
      expect(bytes.length).toBe(3 * stride);
      for (let f = 0; f < 3; f++) {
        for (const [bar, x] of [16, 48, 80, 112, 144].entries()) {
          const chroma = 16 * 80 + x / 2;
          const channels = [32 * 160 + x, pixels + chroma, pixels + pixels / 4 + chroma];
          for (const [plane, pos] of channels.entries()) {
            expect(Math.abs(bytes[f * stride + pos]! - rec709Samples[bar]![plane]!)).toBeLessThanOrEqual(4);
          }
        }
      }
    }
    expect(decode(defaultVp9, "yuv420p").equals(decode(vp9, "yuv420p"))).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
