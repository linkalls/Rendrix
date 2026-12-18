import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAudioDataReader } from "../packages/rendrix/src/remotion-audio-data";

const dir = await mkdtemp(join(tmpdir(), "rendrix-flac-waveform-bench-"));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const flag = "RENDRIX_DIRECT_FLAC_WAVEFORM";
const previous = process.env[flag];
const count = 12, pairs = 5;
const modes = ["probe", "direct"] as const;
type Mode = typeof modes[number];
type Kind = "whole" | "window";
function run(args: string[]) {
  const call = Bun.spawnSync([ffmpeg, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000 });
  if (!call.success) throw new Error(call.stderr.toString());
  return call.stdout.toString();
}

try {
  const fixtures = Array.from({ length: count }, (_, i) => {
    const rate = [16_000, 44_100, 48_000, 96_000][i % 4]!, src = join(dir, `clip-${i}.flac`);
    const channels = 1 + i % 2;
    run(["-v", "error", "-f", "lavfi", "-i", `aevalsrc=sin(t*1187)|cos(t*2311):s=${rate}`,
      "-af", `atrim=end_sample=${rate * 3 + 49 + i}`, "-ac", String(channels), "-c:a", "flac",
      "-sample_fmt", i % 2 ? "s32" : "s16", "-bits_per_raw_sample", i % 2 ? "24" : "16", src]);
    return { src, rate, channels };
  });

  function measure(kind: Kind, mode: Mode) {
    process.env[flag] = mode === "probe" ? "0" : "1";
    const reader = createLocalAudioDataReader(dir);
    const started = performance.now();
    const outputs = fixtures.map(({ src, rate, channels }) => kind === "whole"
      ? { audioData: reader.read(src, { sampleRate: 32_000 }), dataOffsetInSeconds: 0 }
      : reader.readWindow({ src, fps: rate, frame: 2 * rate + 19, channelIndex: channels - 1, windowInSeconds: .3 }));
    const elapsed = performance.now() - started;
    const hash = createHash("sha256");
    for (const { audioData, dataOffsetInSeconds } of outputs) {
      assert(audioData);
      hash.update(JSON.stringify([dataOffsetInSeconds, audioData.durationInSeconds, audioData.sampleRate, audioData.numberOfChannels]));
      for (const lane of audioData.channelWaveforms) hash.update(new Uint8Array(lane.buffer, lane.byteOffset, lane.byteLength));
    }
    return { elapsed, digest: hash.digest("hex") };
  }

  const stats: Record<Kind, Record<Mode, number[]>> = { whole: { probe: [], direct: [] }, window: { probe: [], direct: [] } };
  const digests: Partial<Record<Kind, string>> = {};
  for (const kind of ["window", "whole"] as const) {
    for (let pair = 0; pair <= pairs; pair++) {
      for (const mode of (pair % 2 ? [...modes].reverse() : modes)) {
        const { elapsed, digest } = measure(kind, mode);
        digests[kind] ??= digest;
        assert.equal(digest, digests[kind], `${kind} sample bytes, offsets or duration changed`);
        if (pair) stats[kind][mode].push(+elapsed.toFixed(2));
      }
    }
  }
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1];
  console.log(JSON.stringify({ cpu: cpus()[0]?.model, os: process.platform, bun: Bun.version,
    ffmpeg: run(["-version"]).split("\n")[0], count, pairs, warmupPairs: 1,
    waveformDigests: digests, medianMs: Object.fromEntries(Object.entries(stats)
      .map(([kind, s]) => [kind, { probe: median(s.probe), direct: median(s.direct) }])), samplesMs: stats }, null, 2));
} finally {
  if (previous === undefined) delete process.env[flag]; else process.env[flag] = previous;
  await rm(dir, { recursive: true, force: true });
}
