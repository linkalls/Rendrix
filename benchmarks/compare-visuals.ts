// Full-stream SSIM and sampled decoded frames. Run outside timed benchmarks.
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
export {};
const [native, remotion, name = "comparison"] = Bun.argv.slice(2);
if (!native || !remotion) throw new Error("Usage: bun benchmarks/compare-visuals.ts NATIVE.mp4 REMOTION.mp4 NAME");
const root = resolve("artifacts/performance/visual", name);
await mkdir(root, { recursive: true });
const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
async function probe(input: string) {
  const child = Bun.spawn([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-select_streams", "v:0",
    "-show_frames", "-show_entries",
    "stream=width,height,nb_frames,r_frame_rate,duration,pix_fmt,color_space,time_base:frame=best_effort_timestamp",
    "-of", "json", input], { stdout: "pipe", stderr: "inherit" });
  const data = JSON.parse(await new Response(child.stdout).text());
  if (await child.exited !== 0) throw new Error("Cannot probe comparison input");
  const stream = data.streams?.[0];
  const timeBase = /^(\d+)\/([1-9]\d*)$/.exec(stream?.time_base ?? "");
  const timestamps: number[] = data.frames?.map((frame: { best_effort_timestamp?: number }) => frame.best_effort_timestamp) ?? [];
  if (!timeBase || BigInt(timeBase[1]) <= 0n || !timestamps.length ||
    timestamps.length !== Number(stream.nb_frames) || timestamps.some(timestamp => !Number.isSafeInteger(timestamp)))
    throw new Error(`Missing or invalid decoded frame timestamps: ${input}`);
  return { stream, timestamps, numerator: BigInt(timeBase[1]), denominator: BigInt(timeBase[2]) };
}
const left = await probe(native), right = await probe(remotion);
const { stream: a } = left, { stream: b } = right;
if (a.width !== b.width || a.height !== b.height || a.nb_frames !== b.nb_frames || a.r_frame_rate !== b.r_frame_rate || Math.abs(Number(a.duration)-Number(b.duration))>0.001)
  throw new Error("Comparison requires equal dimensions, frame counts, FPS and duration");
for (const [index, timestamp] of left.timestamps.entries()) {
  const nativeTicks = BigInt(timestamp) * left.numerator * right.denominator;
  const referenceTicks = BigInt(right.timestamps[index]) * right.numerator * left.denominator;
  if (nativeTicks !== referenceTicks) throw new Error(`Decoded video PTS differ at frame ${index}`);
}
const sampledFrames = [0, Math.floor((Number(a.nb_frames)-1)/2), Number(a.nb_frames)-1];
const child = Bun.spawn([ffmpeg, "-hide_banner", "-i", native, "-i", remotion,
  "-filter_complex", "[0:v][1:v]ssim", "-an", "-f", "null", "-"], { stdout: "ignore", stderr: "pipe" });
const diagnostics = await new Response(child.stderr).text();
if (await child.exited !== 0) throw new Error(diagnostics);
const ssim = diagnostics.match(/SSIM Y:.*$/m)?.[0];
if (!ssim) throw new Error("SSIM metric missing");
for (const [index, input] of [native, remotion].entries()) {
  const preview = Bun.spawn([ffmpeg, "-v", "error", "-y", "-i", input, "-vf", `select='${sampledFrames.map(n=>`eq(n,${n})`).join("+")}'`, "-fps_mode", "vfr",
    `${root}/${index === 0 ? "native" : "remotion"}-%02d.png`], { stdout: "ignore", stderr: "inherit" });
  if (await preview.exited !== 0) throw new Error("Sample extraction failed");
}
await Bun.write(`${root}/metrics.json`, JSON.stringify({ native, remotion, ssim, sampledFrames, native_stream:a, remotion_stream:b,
  native_bytes: Bun.file(native).size, remotion_bytes: Bun.file(remotion).size,
  matched_video_pts: left.timestamps.length,
  boundary: "Decoded video SSIM with equal dimensions, frame count, FPS, duration and frame PTS." }, null, 2));
console.log(ssim);
