// Full-stream SSIM and sampled decoded frames. Run outside timed benchmarks.
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
export {};
const [native, remotion, name = "comparison"] = Bun.argv.slice(2);
if (!native || !remotion) throw new Error("Usage: bun benchmarks/compare-visuals.ts NATIVE.mp4 REMOTION.mp4 NAME");
const root = resolve("artifacts/performance/visual", name);
await mkdir(root, { recursive: true });
const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
const child = Bun.spawn([ffmpeg, "-hide_banner", "-i", native, "-i", remotion,
  "-filter_complex", "[0:v][1:v]ssim", "-an", "-f", "null", "-"], { stdout: "ignore", stderr: "pipe" });
const diagnostics = await new Response(child.stderr).text();
if (await child.exited !== 0) throw new Error(diagnostics);
const ssim = diagnostics.match(/SSIM Y:.*$/m)?.[0];
if (!ssim) throw new Error("SSIM metric missing");
for (const [index, input] of [native, remotion].entries()) {
  const preview = Bun.spawn([ffmpeg, "-v", "error", "-y", "-i", input, "-vf", "select='eq(n,0)+eq(n,74)+eq(n,149)'", "-fps_mode", "vfr",
    `${root}/${index === 0 ? "native" : "remotion"}-%02d.png`], { stdout: "ignore", stderr: "inherit" });
  if (await preview.exited !== 0) throw new Error("Sample extraction failed");
}
await Bun.write(`${root}/metrics.json`, JSON.stringify({ native, remotion, ssim, boundary: "decoded H264 full stream; same dimensions, fps and duration required; visual differences need review" }, null, 2));
console.log(ssim);
