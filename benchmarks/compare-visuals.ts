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
    "-show_entries", "stream=width,height,nb_frames,r_frame_rate,duration,pix_fmt,color_space", "-of", "json", input], { stdout: "pipe", stderr: "inherit" });
  const data = JSON.parse(await new Response(child.stdout).text());
  if (await child.exited !== 0) throw new Error("Cannot probe comparison input");
  return data.streams[0];
}
const a = await probe(native), b = await probe(remotion);
if (a.width !== b.width || a.height !== b.height || a.nb_frames !== b.nb_frames || a.r_frame_rate !== b.r_frame_rate || Math.abs(Number(a.duration)-Number(b.duration))>0.001)
  throw new Error("Comparison requires equal dimensions, frame counts, FPS and duration");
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
  boundary: "decoded H264 full stream; equal dimensions, fps and duration; visual differences need review" }, null, 2));
console.log(ssim);
