// Run after timing, never alongside rendering benchmarks.
import { resolve } from "node:path";
export {};
const reports = Bun.argv.slice(2);
if (!reports.length) throw new Error("Pass one or more native/Remotion results.json files");
const results: unknown[] = [];
for (const reportPath of reports) {
  const report = await Bun.file(reportPath).json();
  for (const row of report.results.filter((row: { warmup: boolean; run: number }) => !row.warmup && row.run === 0)) {
    const out = row.out ?? row.metrics.out;
    const child = Bun.spawn([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-select_streams", "v:0",
      "-show_frames", "-show_entries", "frame=best_effort_timestamp_time,width,height", "-of", "json", out], { stdout: "pipe", stderr: "inherit" });
    const data = JSON.parse(await new Response(child.stdout).text());
    if (await child.exited !== 0 || data.frames.length !== row.frames) throw new Error(`Invalid frames: ${out}`);
    for (const [i, frame] of data.frames.entries()) {
      if (frame.width !== row.width || frame.height !== row.height || Math.abs(Number(frame.best_effort_timestamp_time) - i / row.fps) > 0.00001)
        throw new Error(`Invalid dimensions or timestamp at ${out} frame ${i}`);
    }
    results.push({ out, frames: row.frames, timestamps: "all frames start at zero, match index/fps", dimensions: "all match" });
  }
}
const path = resolve("artifacts/performance/validation-timestamps.json");
await Bun.write(path, JSON.stringify(results, null, 2));
console.log(path);
