import { expect, test } from "bun:test";
import { link, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replaceAudio } from "rendrix/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

function command(args: string[]) {
  const p = Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe", timeout: 15_000 });
  if (!p.success) throw new Error(`${args[0]}: ${p.stderr.toString()}`);
  return p.stdout;
}

function videoPackets(path: string) {
  return command([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash", "-of", "csv=p=0", path]).toString();
}

function audioRate(path: string) {
  const pcm = command([ffmpeg, "-v", "error", "-ss", "0.3", "-i", path, "-map", "0:a:0", "-t", "1",
    "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"]);
  let peaks = 0, previous = 0;
  for (let i = 0; i < 24000; i++) {
    const v = pcm.readInt16LE(i * 2);
    if (v >= 0 && previous < 0) peaks++;
    previous = v;
  }
  return peaks;
}

const toolsAvailable = Bun.spawnSync([ffmpeg, "-version"]).success && Bun.spawnSync([ffprobe, "-version"]).success;
const encoderList = toolsAvailable ? command([ffmpeg, "-v", "error", "-encoders"]).toString() : "";
const hasEncoder = (name: string) => new RegExp(`\\b${name}\\b`, "u").test(encoderList);

test.skipIf(!toolsAvailable || !hasEncoder("libx264"))(
  "replace-audio CLI preserves VFR H.264 packets, B-frame timing and Unicode chapters", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-replace-"));
    try {
      const videoSource = join(dir, "source.mp4"), audioWav = join(dir, "voice.wav"), outputLocation = join(dir, "out.mp4");
      const meta = join(dir, "labels.txt");
      await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=問い\n" +
        "[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=答え \\# 2\n");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=30:d=2",
        "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a",
        "-map_chapters", "2", "-vf", "select='not(eq(mod(n,7),3))'", "-fps_mode", "vfr", "-c:v", "libx264", "-threads:v", "2",
        "-c:a", "aac", videoSource]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=2", "-c:a", "pcm_s16le", audioWav]);
      const before = videoPackets(videoSource);
      const frames = before.trim().split("\n");
      expect(frames.length).toBe(51);
      const presentation = frames.map(row => Number(row.split(",")[0])).sort((a, b) => a - b);
      expect(new Set(presentation.slice(1).map((n, i) => n - presentation[i]!)).size).toBeGreaterThan(1);
      expect(frames.some(row => Number(row.split(",")[1]) < 0)).toBe(true);
      const options = [process.execPath, cli, "replace-audio", videoSource, "--audio-wav", audioWav, "--out", outputLocation];
      expect(JSON.parse(command(options).toString())).toEqual({
        outputLocation, videoPackets: 51, durationSeconds: 2, audioSampleRate: 24000, audioChannels: 1, chapterCount: 2,
      });
      expect(videoPackets(outputLocation)).toEqual(before);
      expect(audioRate(videoSource)).toBeWithin(438, 443);
      expect(audioRate(outputLocation)).toBeWithin(658, 663);
      const inspect = (path: string) => JSON.parse(command([ffprobe, "-v", "error", "-show_chapters", "-of", "json", path]).toString());
      // FFmpeg versions may store the same times with a different chapter time base.
      const clock = (path: string) => inspect(path).chapters.map((x: { start_time: string; end_time: string; tags: { title: string } }) =>
        [x.start_time, x.end_time, x.tags.title]);
      expect(clock(outputLocation)).toEqual(clock(videoSource));
      expect(inspect(outputLocation).chapters.map((x: { tags: { title: string } }) => x.tags.title)).toEqual(["問い", "答え # 2"]);
      const saved = await Bun.file(outputLocation).bytes();
      expect(Bun.spawnSync(options).stderr.toString()).toContain("Output already exists");
      const short = join(dir, "short.wav");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=660:r=24000:d=1", "-c:a", "pcm_s16le", short]);
      await expect(replaceAudio({ videoSource, audioWav: short, outputLocation, force: true })).rejects.toThrow("duration must match");
      expect(await Bun.file(outputLocation).bytes()).toEqual(saved);
      const alias = join(dir, "alias.mp4");
      await link(videoSource, alias);
      await expect(replaceAudio({ videoSource, audioWav, outputLocation: alias, force: true })).rejects.toThrow("differ from both");
      expect(videoPackets(alias)).toEqual(before);
      expect((await readdir(dir)).some(name => name.startsWith(".rendrix-replace-audio-"))).toBe(false);
      console.log("Soundtrack replacement: 51 VFR H.264 packets identical, 440→660 Hz, Unicode chapters preserved");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000,
);

for (const { codec, encoder, extra } of [
  { codec: "HEVC", encoder: "libx265", extra: ["-tag:v", "hvc1", "-x265-params", "pools=none:frame-threads=1:log-level=error"] },
  { codec: "AV1", encoder: "libaom-av1", extra: ["-cpu-used", "8"] },
]) {
  test.skipIf(!toolsAvailable || !hasEncoder(encoder))(`replaceAudio copies silent ${codec} video and adds stereo 44.1 kHz AAC`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-replace-codec-"));
    try {
      const videoSource = join(dir, "silent.mp4"), audioWav = join(dir, "voice.wav"), outputLocation = join(dir, "out.mp4");
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1",
        "-an", "-c:v", encoder, "-threads:v", "2", ...extra, videoSource]);
      command([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=510:r=44100:d=1", "-ac", "2", "-c:a", "pcm_s16le", audioWav]);
      expect(await replaceAudio({ videoSource, audioWav, outputLocation })).toMatchObject({
        videoPackets: 10, audioChannels: 2, audioSampleRate: 44100, chapterCount: 0,
      });
      expect(videoPackets(outputLocation)).toEqual(videoPackets(videoSource));
      console.log("Soundtrack replacement: " + codec + " packet timing and bytes preserved");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
}

test("replaceAudio rejects a pre-aborted request and ambiguous CLI flags before opening input", async () => {
  const root = tmpdir();
  const signal = AbortSignal.abort(new Error("cancelled before opening"));
  await expect(replaceAudio({ videoSource: join(root, "absent.mp4"), audioWav: join(root, "absent.wav"),
    outputLocation: join(root, "unused.mp4"), signal })).rejects.toThrow("cancelled before opening");
  const r = Bun.spawnSync([process.execPath, cli, "replace-audio", "input.mp4", "--audio-wav", "a.wav", "--out", "a.mp4", "--out", "b.mp4"]);
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("Pass --out only once");
});
