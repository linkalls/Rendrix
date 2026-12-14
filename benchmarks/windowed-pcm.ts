import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAudioDataReader } from "../packages/rendrix/src/remotion-audio-data";

const scratch = await mkdtemp(join(tmpdir(), "rendrix-windowed-pcm-bench-"));
const original = process.env.RENDRIX_DIRECT_PCM_WINDOWS;
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const durationSeconds = 600, rate = 48_000, seeks = 30, pairs = 5;
const results: Record<"ffmpeg" | "direct", number[]> = { ffmpeg: [], direct: [] };
function run(args: string[]) {
  const p = Bun.spawnSync(args, { stdin: "ignore", stderr: "pipe", stdout: "pipe", timeout: 60_000 });
  if (!p.success) throw new Error(p.stderr.toString());
  return p.stdout.toString();
}
const median = (values: number[]) => Number(values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!.toFixed(2));
try {
  const src = join(scratch, "narration.wav");
  run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=443:r=" + rate + ":d=" + durationSeconds,
    "-f", "lavfi", "-i", "sine=f=751:r=" + rate + ":d=" + durationSeconds,
    "-filter_complex", "[0:a][1:a]join=inputs=2:channel_layout=stereo", "-c:a", "pcm_s16le", src]);
  let expected: string | undefined;
  for (let pair = 0; pair <= pairs; pair++) {
    for (const kind of pair % 2 === 0 ? ["ffmpeg", "direct"] as const : ["direct", "ffmpeg"] as const) {
      process.env.RENDRIX_DIRECT_PCM_WINDOWS = kind === "ffmpeg" ? "0" : "1";
      const reader = createLocalAudioDataReader(scratch);
      const h = new Bun.CryptoHasher("sha256");
      const start = performance.now();
      for (let i = 0; i < seeks; i++) {
        const second = i === seeks - 1 ? 599.75 : .125 + 19 * i;
        const { audioData, dataOffsetInSeconds } = reader.readWindow({
          src, fps: 8, frame: second * 8, windowInSeconds: .5, channelIndex: i % 2,
        });
        assert(audioData && audioData.sampleRate === rate && audioData.durationInSeconds === durationSeconds);
        const channel = audioData.channelWaveforms[0]!;
        h.update(String(dataOffsetInSeconds) + ":" + channel.length + "\n");
        h.update(new Uint8Array(channel.buffer, channel.byteOffset, channel.byteLength));
      }
      const elapsed = performance.now() - start;
      const sha256 = h.digest("hex");
      assert.equal(sha256, expected ?? sha256, "Waveform samples or windows changed");
      expected = sha256;
      if (pair > 0) results[kind].push(elapsed);
      reader.clear();
    }
  }
  console.log(JSON.stringify({ cpu: cpus()[0]?.model, platform: process.platform, arch: process.arch,
    bun: Bun.version, ffmpeg: run([ffmpeg, "-version"]).split("\n")[0], ffprobe: run([ffprobe, "-version"]).split("\n")[0],
    source: { durationSeconds, rate, channels: 2, codec: "pcm_s16le" }, seeks, windowSeconds: .5, pairs, warmupPairs: 1,
    timelineAndWaveformSha256: expected, medianMs: { ffmpeg: median(results.ffmpeg), direct: median(results.direct) },
    samplesMs: results }, null, 2));
} finally {
  if (original === undefined) delete process.env.RENDRIX_DIRECT_PCM_WINDOWS;
  else process.env.RENDRIX_DIRECT_PCM_WINDOWS = original;
  await rm(scratch, { recursive: true, force: true });
}
