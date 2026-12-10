import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderMedia } from "rendrix/render";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/color-bars.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const base = { input: fixture, composition: { id: "ColorBars" }, renderer: "cpu" } as const;
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

function run(command: string[]) {
  const result = Bun.spawnSync(command, { stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

function probe(path: string) {
  return JSON.parse(run([ffprobe, "-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", path]).toString());
}

function pixels(path: string) {
  return run([ffmpeg, "-v", "error", "-i", path, "-map", "0:v:0", "-pix_fmt", "yuv420p",
    "-threads", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
}

function frameTimestamps(path: string) {
  return JSON.parse(run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
    "-show_entries", "frame=best_effort_timestamp", "-of", "json", path]).toString())
    .frames.map((frame: { best_effort_timestamp: number }) => Number(frame.best_effort_timestamp));
}

test("MPEG-TS rejects an incompatible encoder, pixel format, audio codec or filename", async () => {
  const options = { input: "missing.tsx", out: "demo.ts" } as const;
  await expect(render({ ...options, encoder: "h264_nvenc" })).rejects.toThrow("requires libx264");
  await expect(render({ ...options, audioCodec: "opus" })).rejects.toThrow("must be aac");
  await expect(render({ ...options, avcChromaFormat: "yuv444p" })).rejects.toThrow("requires opaque .mp4 or .mkv");
  await expect(render({ ...options, metadata: { title: "Demo" } })).rejects.toThrow("metadata requires MP4");
  await expect(renderMedia({ ...base, codec: "h264-ts", outputLocation: "wrong.mp4" })).rejects.toThrow("local .ts");
  const command = Bun.spawnSync([process.execPath, cli, "render", "missing.tsx", "wrong.mp4", "--codec", "h264-ts"]);
  expect(command.exitCode).toBe(1);
  expect(command.stderr.toString()).toContain("requires a .ts output filename");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("MPEG-TS CLI, buffers and short muted ranges decode without a forced demuxer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-ts-short-"));
  try {
    const native = join(dir, "opaque.TS");
    run([process.execPath, cli, "render", fixture, "ColorBars", native, "--remotion-entry",
      "--renderer", "cpu", "--codec", "h264-ts", "--muted", "--crf", "8", "--color-space", "bt709"]);
    expect(probe(native)).toMatchObject({ format: { format_name: "mpegts" },
      streams: [{ codec_name: "h264", pix_fmt: "yuv420p", color_space: "bt709", time_base: "1/90000", nb_read_frames: "3" }] });
    const mp4 = join(dir, "reference.mp4");
    await renderMedia({ ...base, codec: "h264", outputLocation: mp4, muted: true, crf: 8, colorSpace: "bt709" });
    expect(pixels(native).equals(pixels(mp4))).toBe(true);
    const pts = frameTimestamps(native);
    expect(pts.map((p: number) => p - pts[0])).toEqual([0, 9000, 18000]);
    const marker = await renderMedia({ ...base, codec: "h264-ts", muted: true, crf: 8, colorSpace: "bt709" });
    expect(marker.contentType).toBe("video/mp2t");
    const copy = join(dir, "buffer.ts");
    await Bun.write(copy, marker.buffer);
    expect(pixels(copy).equals(pixels(native))).toBe(true);
    for (const count of [1, 2]) {
      const out = join(dir, `short-${count}.ts`);
      await renderMedia({ ...base, codec: "h264-ts", outputLocation: out, muted: true, frameRange: [0, count - 1] });
      expect(probe(out).streams).toMatchObject([{ codec_name: "h264", nb_read_frames: String(count) }]);
      expect(pixels(out).length).toBe(count * 160 * 64 * 3 / 2);
    }
    const rejected = Bun.spawnSync([process.execPath, cli, "render", fixture, "ColorBars", native,
      "--remotion-entry", "--renderer", "cpu", "--muted", "--no-overwrite"]);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr.toString()).toContain("Output already exists");
    expect(pixels(native).equals(pixels(mp4))).toBe(true);
    expect((await readdir(dir)).some(name => name.includes(".partial."))).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("MPEG-TS AAC retains stereo content and relative timing at 48 and 44.1 kHz", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-ts-audio-"));
  try {
    const audioWav = join(dir, "tone.wav");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "aevalsrc=0.45*sin(2*PI*440*t)|0.3*sin(2*PI*660*t):s=48000:d=1.1", "-c:a", "pcm_s16le", audioWav]);
    // Exercise AAC resampling with a source longer than the output. The video
    // is clipped to 3 frames; only the corresponding source audio may appear.
    for (const sampleRate of [48000, 44100] as const) {
      const out = join(dir, `sound-${sampleRate}.ts`);
      await render({ input: fixture, composition: "ColorBars", renderer: "cpu", remotionEntry: true, out,
        audioWav, sampleRate, audioCodec: "aac", audioBitrate: "128k" });
      const result = probe(out);
      expect(result.streams).toMatchObject([
        { codec_name: "h264", nb_read_frames: "3", time_base: "1/90000" },
        { codec_name: "aac", channels: 2, sample_rate: String(sampleRate), time_base: "1/90000" },
      ]);
      expect(Math.abs(Number(result.streams[0].start_time) - Number(result.streams[1].start_time) - 1024 / sampleRate))
        .toBeLessThan(0.000034);
      const audio = run([ffmpeg, "-v", "error", "-i", out, "-map", "0:a:0", "-f", "f32le", "pipe:1"]);
      const count = audio.length / 8;
      expect(count).toBeGreaterThanOrEqual(sampleRate * .3);
      expect(count).toBeLessThanOrEqual(sampleRate * .3 + 2048);
      const amplitude = (channel: number, hz: number) => {
        let sine = 0, cosine = 0;
        for (let i = Math.floor(sampleRate * .04); i < Math.floor(sampleRate * .09); i++) {
          const sample = audio.readFloatLE(i * 8 + channel * 4);
          sine += sample * Math.sin(2 * Math.PI * hz * i / sampleRate);
          cosine += sample * Math.cos(2 * Math.PI * hz * i / sampleRate);
        }
        return Math.hypot(sine, cosine);
      };
      expect(amplitude(0, 440)).toBeGreaterThan(amplitude(0, 660) * 10);
      expect(amplitude(1, 660)).toBeGreaterThan(amplitude(1, 440) * 10);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("MPEG-TS very short AAC export and disjoint video ranges keep valid clocks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-ts-cuts-"));
  try {
    const short = join(dir, "short-aac.ts");
    await render({ input: fixture, composition: "ColorBars", renderer: "cpu", remotionEntry: true,
      out: short, configOverrides: { fps: 240 }, frames: 1, enforceAudioTrack: true });
    expect(probe(short)).toMatchObject({ format: { format_name: "mpegts" }, streams: [
      { codec_name: "h264", nb_read_frames: "1" }, { codec_name: "aac", sample_rate: "48000" },
    ] });

    const cutFixture = fileURLToPath(new URL("./fixtures/remotion-scope/render-media-cuts.jsx", import.meta.url));
    const cut = join(dir, "cut.ts");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1.8",
      "-c:a", "pcm_s16le", join(dir, "tones.wav")]);
    await renderMedia({ ...base, input: cutFixture, composition: { id: "Cuts" }, muted: true,
      codec: "h264-ts", outputLocation: cut, publicDir: dir, frameRange: [[0, 4], [12, 17]] });
    const rangePts = frameTimestamps(cut);
    expect(rangePts.map((p: number) => p - rangePts[0])).toEqual(Array.from({ length: 11 }, (_, i) => i * 9000));
    const bytes = pixels(cut);
    const stride = 64 * 48 * 3 / 2;
    expect(bytes.length).toBe(stride * 11);
    expect(bytes[0]).toBeGreaterThan(220);
    expect(bytes[4 * stride]).toBeGreaterThan(220);
    expect(bytes[5 * stride]).toBeLessThan(24);
    expect(bytes[10 * stride]).toBeLessThan(24);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!process.env.RENDRIX_ENGINE || process.platform !== "linux")(
  "a timed-out MPEG-TS verification preserves the previous export and removes just this render's stages",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-ts-timeout-"));
    const out = join(dir, "previous.ts");
    const unrelated = join(dir, "previous.other.partial.ts");
    const lock = join(dir, "reached-probe");
    const wrapper = join(dir, "ffprobe");
    const previousProbe = process.env.RENDRIX_FFPROBE;
    const options = { ...base, outputLocation: out, codec: "h264-ts", enforceAudioTrack: true } as const;
    const restoreProbe = () => {
      if (previousProbe === undefined) delete process.env.RENDRIX_FFPROBE;
      else process.env.RENDRIX_FFPROBE = previousProbe;
    };
    try {
      // Keep a real, playable prior export, not just an empty target path.
      await renderMedia({ ...options, frameRange: [0, 0] });
      const original = await readFile(out);
      await Bun.write(unrelated, "another export's staging file");
      // Stall only final verification after real encode and remux. Suspend this render's
      // worker as well, so Rust destructors cannot silently clean up for Bun.
      await Bun.write(wrapper, `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    *.partial.ts)
      test -s "$arg" || exit 2
      printf '%s %s\n' "$PPID" "$$" > "${lock}"
      kill -STOP "$PPID" || exit 3
      exec sleep 90
      ;;
  esac
done
exec "${ffprobe}" "$@"
`);
      await chmod(wrapper, 0o755);
      process.env.RENDRIX_FFPROBE = wrapper;
      await expect(renderMedia({ ...options, timeoutMs: 2_500 })).rejects.toThrow("timed out waiting for MPEG-TS finalization");
      restoreProbe();
      const pids = (await readFile(lock, "utf8")).trim().split(/\s+/).map(Number);
      expect(pids).toHaveLength(2);
      const [workerPid, probePid] = pids;
      expect(workerPid).toBeGreaterThan(1);
      expect(probePid).toBeGreaterThan(1);
      expect(() => process.kill(workerPid!, 0)).toThrow();
      // A running helper must not survive. Some containers delay reaping a
      // zombie after its suspended parent is killed.
      const proc = await readFile(`/proc/${probePid}/stat`, "utf8").catch(() => "");
      expect(!proc || proc.slice(proc.lastIndexOf(")") + 2).startsWith("Z ")).toBe(true);
      expect(await readFile(out)).toEqual(original);
      expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual(["previous.other.partial.ts"]);

      await renderMedia(options);
      expect(probe(out).streams).toMatchObject([
        { codec_name: "h264", nb_read_frames: "3" },
        { codec_name: "aac", channels: 2 },
      ]);
      expect(await Bun.file(unrelated).text()).toBe("another export's staging file");
    } finally {
      restoreProbe();
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000,
);
