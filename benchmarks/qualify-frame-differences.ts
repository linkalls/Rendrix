// Quantify non-identical full streams; preserve strict hash failures separately.
import "./lock";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
export {};
const report = await Bun.file("artifacts/performance/validation-frames.json").json();
const root = resolve("artifacts/performance/quality");
await mkdir(root, { recursive: true });
const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
const seen = new Set<string>();
const results: Record<string, unknown>[] = [];
async function run(args: string[], raw = false) {
  const child = Bun.spawn([ffmpeg, ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [bytes, error] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text()]);
  if (await child.exited !== 0) throw new Error(error);
  return raw ? new Uint8Array(bytes) : error;
}
for (const row of report.results.filter((r: any) => !r.identical)) {
  const key = `${row.key}/${row.sequence_sha256}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const id = `case-${results.length}`;
  const diagnostics = await run(["-hide_banner", "-i", row.reference, "-i", row.path,
    "-filter_complex", `[0:v]split[a][c];[1:v]split[b][d];[a][b]ssim=stats_file=${id}-ssim.log[s];[c][d]psnr=stats_file=${id}-psnr.log[p]`,
    "-map", "[s]", "-map", "[p]", "-an", "-f", "null", "-"]) as string;
  const stats = (await Bun.file(`${root}/${id}-ssim.log`).text()).trim().split(/\r?\n/);
  const values = stats.map(line => Number(line.match(/All:([\d.]+)/)?.[1]));
  // FFmpeg rounds per-frame SSIM; when every score rounds to one, sample a
  // hash-different frame instead of falsely describing frame zero as worst.
  const roundedToOne = values.every(value => value === 1);
  const worst = roundedToOne ? row.changed_frames[0] : values.indexOf(Math.min(...values));
  const pixels = [];
  for (const [i, input] of [row.reference, row.path].entries()) {
    pixels.push(await run(["-v", "error", "-i", input, "-vf", `select=eq(n\\,${worst})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], true) as Uint8Array);
    await run(["-v", "error", "-y", "-i", input, "-vf", `select=eq(n\\,${worst})`, "-frames:v", "1", `${id}-${i}.png`]);
  }
  if (pixels[0].length !== pixels[1].length || !pixels[0].length) throw new Error("Invalid decoded pair");
  let sum = 0, maximum = 0, changedPixels = 0;
  for (let i = 0; i < pixels[0].length; i += 3) {
    let pixelMaximum = 0;
    for (let c = 0; c < 3; c++) {
      const delta = Math.abs(pixels[0][i+c]! - pixels[1][i+c]!);
      sum += delta; maximum = Math.max(maximum, delta); pixelMaximum = Math.max(pixelMaximum, delta);
    }
    changedPixels += Number(pixelMaximum > 16);
  }
  const result = { id, key: row.key, version: row.version, reference: row.reference, path: row.path,
    full_stream_ssim: diagnostics.match(/SSIM Y:.*$/m)?.[0], full_stream_psnr: diagnostics.match(/PSNR y:.*$/m)?.[0],
    frame_selection: roundedToOne ? "first hash-different frame; SSIM rounded to one" : "minimum reported SSIM",
    worst_ssim: values[worst], worst_frame: worst, worst_frame_rgb_mae: sum / pixels[0].length,
    worst_frame_rgb_max: maximum, worst_frame_pixels_over_16: changedPixels / (pixels[0].length/3) };
  results.push(result);
  console.log(result);
}
await Bun.write(`${root}/results.json`, JSON.stringify({ boundary: "Unique changed decoded sequences; full-stream SSIM/PSNR; RGB metrics at minimum-SSIM frame. Baseline repeat variation retained.", results }, null, 2));
