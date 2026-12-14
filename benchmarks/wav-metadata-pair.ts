import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { probeLocalAudioDuration } from "../packages/rendrix/src/remotion-audio-metadata";

const parentPath = process.argv[2];
if (!parentPath) throw new Error("Pass the parent audio metadata module (next to the candidate module).");
const parent = (await import(pathToFileURL(resolve(parentPath)).href)).probeLocalAudioDuration as typeof probeLocalAudioDuration;
const root = await mkdtemp(join(tmpdir(), "rendrix-wav-metadata-pair-"));
try {
  const rates = [16_000, 22_050, 24_000, 32_000, 44_100, 48_000];
  const files = await Promise.all(Array.from({length: 24}, async (_, i) => {
    const rate = rates[i % rates.length]!;
    const samples = Math.floor(rate * (0.4 + i / 20)) + 2;
    const file = join(root, `cue-${i}.wav`);
    const data = Buffer.alloc(44 + samples * 2);
    data.write("RIFF", 0);
    data.writeUInt32LE(data.length - 8, 4);
    data.write("WAVEfmt ", 8);
    data.writeUInt32LE(16, 16);
    data.writeUInt16LE(1, 20);
    data.writeUInt16LE(1, 22);
    data.writeUInt32LE(rate, 24);
    data.writeUInt32LE(rate * 2, 28);
    data.writeUInt16LE(2, 32);
    data.writeUInt16LE(16, 34);
    data.write("data", 36);
    data.writeUInt32LE(samples * 2, 40);
    for (let s = 0; s < samples; ++s) data.writeInt16LE(Math.round(Math.sin(s * 440 * Math.PI * 2 / rate) * 8000), 44 + 2 * s);
    await writeFile(file, data);
    return file;
  }));
  const batch = async (probe: typeof probeLocalAudioDuration) => {
    const durations: number[] = [];
    const start = performance.now();
    for (const file of files) durations.push(await probe(file, root));
    return { durations, ms: performance.now() - start };
  };
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const a = await batch(parent), b = await batch(probeLocalAudioDuration);
  if (!same(a.durations, b.durations)) throw new Error(`Parent and candidate WAV durations differ: ${JSON.stringify(a.durations.map((value, i) => [i, value, b.durations[i]]).filter(([, a, b]) => a !== b))}`);
  const times: [number[], number[]] = [[], []];
  for (let i = 0; i < 5; i++) {
    for (const kind of i % 2 === 0 ? [0, 1] as const : [1, 0] as const) {
      const run = await batch(kind === 0 ? parent : probeLocalAudioDuration);
      if (!same(a.durations, run.durations)) throw new Error("WAV duration changed across benchmark repetitions");
      times[kind].push(run.ms);
    }
  }
  const median = (values: number[]) => values.slice().sort((a, b) => a - b)[2]!;
  console.log(JSON.stringify({ workload: "sequential local PCM WAV duration reads; no rendering",
    files: files.length, repetitions: 5, parentMs: times[0], candidateMs: times[1],
    parentMedianMs: median(times[0]), candidateMedianMs: median(times[1]), durationsIdentical: true }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
