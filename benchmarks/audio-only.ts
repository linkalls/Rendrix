import { mkdir, stat } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createElement, Fragment } from "react";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, selectComposition } from "@remotion/renderer";
import { AudioClip } from "../packages/rendrix/src/index";
import { renderLoadedComponent } from "../packages/rendrix/src/render";
import { audioComposition, cues } from "./audio-workload-spec";

const root = resolve(process.env.RENDRIX_AUDIO_BENCH_DIR ?? "artifacts/audio-bench");
const publicDir = resolve(root, "public");
const runs = Number(process.env.RENDRIX_BENCH_RUNS ?? 5);
const concurrency = 2;
const sampleRate = Number(process.env.RENDRIX_AUDIO_BENCH_SAMPLE_RATE ?? 48000);
if (sampleRate !== 44100 && sampleRate !== 48000) throw new Error("Benchmark sample rate must be 44100 or 48000 Hz");
const sourceSampleRate = 48000;
const audioBitrate = "192k";
if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error("Invalid number of paired runs");
const totalSeconds = audioComposition.durationInFrames / audioComposition.fps;
await mkdir(publicDir, { recursive: true });

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
function command(executable: string, args: string[]) {
  const r = spawnSync(executable, args, { maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(r.stderr.toString("utf8") || `${executable} exited ${r.status}`);
  return r.stdout;
}
for (const cue of cues) {
  const t = cue.duration / audioComposition.fps;
  command(ffmpeg, ["-v","error","-y","-f","lavfi","-i",`sine=frequency=${cue.frequency}:sample_rate=${sourceSampleRate}:duration=${t}`,
    "-ac","2","-c:a","pcm_s16le",resolve(publicDir, cue.name)]);
}
const input = resolve("benchmarks/audio-workload.tsx");
const NativeScene = () => createElement(Fragment, null, ...cues.map(cue => createElement(AudioClip, {
  key: cue.name, src: resolve(publicDir, cue.name), from: cue.from, durationInFrames: cue.duration, volume: cue.volume,
})));
const browser = await ensureBrowser({ browserExecutable: process.env.REMOTION_BROWSER });
if (!("path" in browser)) throw new Error("Remotion browser unavailable");
const browserExecutable = browser.path;
const chromiumOptions = { gl: "swangle" as const };
const bundleStart = performance.now();
const serveUrl = await bundle({ entryPoint: input, publicDir });
const bundle_ms = performance.now() - bundleStart;
const selectStart = performance.now();
const composition = await selectComposition({ serveUrl, id: "AudioBench", browserExecutable, chromiumOptions });
const select_ms = performance.now() - selectStart;
if (composition.fps !== audioComposition.fps || composition.durationInFrames !== audioComposition.durationInFrames) {
  throw new Error("Prepared composition does not match the fixture");
}

type Engine = "Rendrix" | "Remotion";
type Format = "wav" | "mp3" | "m4a";
const requestedFormat = process.env.RENDRIX_AUDIO_BENCH_FORMAT;
if (requestedFormat !== undefined && requestedFormat !== "wav" && requestedFormat !== "mp3" && requestedFormat !== "m4a") {
  throw new Error("Benchmark format must be wav, mp3 or m4a");
}
const formats: readonly Format[] = requestedFormat ? [requestedFormat] : ["wav", "mp3", "m4a"];
const codecFor = (format: Format) => format === "m4a" ? "aac" : format;
type Stream = { codec_type: string; codec_name: string; sample_rate: string; channels: number; duration?: string; bit_rate?: string };
function verify(path: string, fileFormat: Format) {
  const probe = JSON.parse(command(ffprobe, ["-v","error","-show_streams","-show_format","-of","json",path]).toString()) as
    { streams: Stream[]; format: { duration: string; format_name: string } };
  const expectedCodec = fileFormat === "wav" ? "pcm_s16le" : codecFor(fileFormat);
  const stream = probe.streams[0];
  if (probe.streams.length !== 1 || stream.codec_type !== "audio" || stream.codec_name !== expectedCodec ||
    stream.sample_rate !== String(sampleRate) || stream.channels !== 2 ||
    !probe.format.format_name.split(",").includes(fileFormat) ||
    Math.abs(Number(probe.format.duration) - totalSeconds) > 0.12 || !Number.isFinite(Number(probe.format.duration))) {
    throw new Error(`Unexpected format for ${path}: ${JSON.stringify(probe)}`);
  }
  const bytes = command(ffmpeg, ["-v","error","-i",path,"-map","0:a:0","-f","s16le","pipe:1"]);
  const samples = bytes.length / 4;
  if (samples % 1 || Math.abs(samples/sampleRate - totalSeconds) > (fileFormat === "wav" ? 0 : 0.12)) {
    throw new Error(`Invalid decoded sample count for ${path}: ${samples}`);
  }
  const rms = (start: number, end: number) => {
    let sum = 0;
    const first = Math.round(start*sampleRate), last = Math.round(end*sampleRate);
    for (let i = first; i < last; i++) sum += (bytes.readInt16LE(i*4)/32768)**2;
    return Math.sqrt(sum/(last-first));
  };
  const power = (start: number, hz: number) => {
    let real = 0, imaginary = 0;
    for (let i = 0; i < sampleRate; i++) {
      const x = bytes.readInt16LE((sampleRate*start+i)*4)/32768;
      const phase = 2*Math.PI*hz*i/sampleRate;
      real += x*Math.cos(phase);
      imaginary += x*Math.sin(phase);
    }
    return (real**2+imaginary**2)/(sampleRate**2);
  };
  const silence = [rms(0.5,1.5),rms(8,9),rms(17,18)];
  const actual = cues.map((cue, i) => {
    const start = cue.from / audioComposition.fps;
    const end = start + cue.duration / audioComposition.fps;
    const tone = power(start+1, cue.frequency);
    const other = power(start+1, cues[1-i].frequency);
    const before = rms(start-0.25, start-0.12);
    const after = rms(end+0.12,end+0.25);
    const active = rms(start+0.12,start+0.25);
    const beforeEnd = rms(end-0.25,end-0.12);
    if (tone < 0.0001 || tone < other * 25 || active < 0.02 || beforeEnd < 0.02 || before > 0.003 || after > 0.003) {
      throw new Error(`Incorrect cue ${cue.frequency}Hz in ${path}`);
    }
    return { frequency: cue.frequency, tone, other, before, active, beforeEnd, after };
  });
  if (silence.some(x => x > 0.003)) throw new Error(`Expected silence between cues in ${path}: ${silence}`);
  return { codec: stream.codec_name, sample_rate: stream.sample_rate, channels: stream.channels,
    bit_rate: stream.bit_rate, duration: Number(probe.format.duration), decoded_samples: samples, silence_rms: silence, cues: actual };
}

const results: Array<{format: Format; engine: Engine; trial: number; elapsed_ms: number; bytes: number;
  verification: ReturnType<typeof verify>}> = [];
const boundary = "Prepared composition to completed on-disk export; includes worker/browser launch per export and encoding; excludes one-time bundling, composition resolution, fixture generation, warmups, and external validation.";
const report = {
  tested_revision: process.env.GITHUB_SHA ?? command("git", ["rev-parse","HEAD"]).toString().trim(),
  remotion: "4.0.547", bun: Bun.version, cpu: cpus()[0]?.model, logical_cpus: availableParallelism(),
  duration_seconds: totalSeconds, source_sample_rate: sourceSampleRate, sample_rate: sampleRate, bitrate_requested_for_lossy: audioBitrate,
  remotion_concurrency: concurrency, bundle_ms, select_ms, boundary, results,
};
const writeReport = () => Bun.write(resolve(root,"audio-results.json"), JSON.stringify(report, null, 2));

async function run(format: Format, engine: Engine, trial: number) {
  const file = resolve(root,`${engine.toLowerCase()}-${trial}.${format}`);
  const before = performance.now();
  if (engine === "Rendrix") {
    await renderLoadedComponent({input,out:file,renderer:"cpu",sampleRate}, NativeScene, audioComposition);
  } else {
    await renderMedia({ serveUrl, composition, codec: codecFor(format), outputLocation: file,
      sampleRate, ...(format === "wav" ? {} : {audioBitrate}),
      browserExecutable, chromiumOptions, concurrency });
  }
  const elapsed_ms = performance.now()-before;
  const verification = verify(file, format);
  if (trial > 0) {
    results.push({format, engine, trial, elapsed_ms, bytes:(await stat(file)).size, verification});
    await writeReport();
  }
  console.log(`${engine} ${format} ${trial ? `trial ${trial}` : "warm-up"}: ${elapsed_ms.toFixed(1)} ms, output verified`);
}

for (const format of formats) {
  await run(format, "Rendrix", 0);
  await run(format, "Remotion", 0);
  for (let i = 0; i < runs; i++) {
    const order: Engine[] = i % 2 ? ["Remotion","Rendrix"] : ["Rendrix","Remotion"];
    for (const engine of order) await run(format, engine, i+1);
  }
}
const median = (numbers: number[]) => {
  const sorted = [...numbers].sort((a,b) => a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};
const rows = formats.map(format => {
  const raw = (engine: Engine) => results.filter(x=>x.format===format && x.engine===engine).map(x=>x.elapsed_ms);
  const native = raw("Rendrix"), baseline = raw("Remotion");
  const pairedRatio = native.map((ms,i)=>baseline[i]/ms);
  const fmt = (n:number) => (n/1000).toFixed(3);
  return `| ${format.toUpperCase()} | ${fmt(median(native))} | ${fmt(median(baseline))} | ${median(pairedRatio).toFixed(2)}× | ${Math.min(...pairedRatio).toFixed(2)}–${Math.max(...pairedRatio).toFixed(2)}× |`;
});
const summary = [
  "# Audio-only benchmark",
  "",
  `${report.cpu}; ${report.logical_cpus} logical CPUs available; Remotion ${report.remotion}; ${totalSeconds}s, stereo ${sampleRate} Hz.`,
  boundary,
  `Remotion preparation outside the timer: bundle ${(bundle_ms/1000).toFixed(3)}s, select ${(select_ms/1000).toFixed(3)}s.`,
  `${runs} alternating pairs per format; all ${results.length} timed files verified with ffprobe and decoded tone/silence checks.`,
  "",
  "| Format | Rendrix median (s) | Remotion median (s) | Median paired speedup | Paired speedup range |",
  "| --- | ---: | ---: | ---: | ---: |",
  ...rows,
  "",
].join("\n");
console.log(summary);
await Bun.write(resolve(root,"summary.md"),summary);
