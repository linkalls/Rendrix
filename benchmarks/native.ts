import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { cpus, totalmem, platform } from "node:os";
import { render } from "../packages/rendrix/src/render";

// Run after building release, without competing compiler or renderer processes.
const root = resolve(process.env.RENDRIX_BENCH_DIR ?? "artifacts/windows-benchmark");
await mkdir(root, { recursive: true });
const cases = process.env.RENDRIX_BENCH_QUICK === "1"
  ? [[1280, 720, 30]] : [[1280, 720, 30], [1920, 1080, 30], [1920, 1080, 60], [3840, 2160, 30]];
const runs = Number(process.env.RENDRIX_BENCH_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 3) throw new Error("At least three measured runs required");
const results: Record<string, unknown>[] = [];
const diagnostic = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "doctor"], {
  env: { ...process.env }, stdout: "pipe", stderr: "inherit",
});
const doctor = JSON.parse(await new Response(diagnostic.stdout).text());
if (await diagnostic.exited !== 0) throw new Error("Doctor failed");
const report = { date: new Date().toISOString(), bun: Bun.version, platform: platform(),
  cpu: cpus()[0]?.model, logical_cpus: cpus().length, memory_bytes: totalmem(),
  engine: process.env.RENDRIX_ENGINE ?? "target/release/rendrix-engine",
  doctor, wgpu_backend: process.env.WGPU_BACKEND ?? "default (DX12 preferred on Windows)",
  encoder: "libx264", preset: "veryfast", crf: 18, warmups_per_case_backend: 1,
  utilization: { cpu: "Rust process CPU time only; excludes Bun and FFmpeg", memory: "Rust process peak RSS only",
    gpu: "unmeasured", gpu_memory: "unmeasured" }, results };
for (const [width, height, fps] of cases) {
  const frames = fps * 5;
  const entry = resolve("artifacts", `native-${width}-${height}-${fps}.tsx`);
  await Bun.write(entry, `import Intro from "../examples/intro";
    export const config={width:${width},height:${height},fps:${fps},durationInFrames:${frames}};
    export default function Video(){return <div style={{transform:"scale(${width / 1280})",transformOrigin:"top left",width:1280,height:720}}><Intro markSrc="../examples/mark.png"/></div>}`);
  for (const renderer of ["cpu", "gpu", "hybrid", "auto"] as const) {
    for (let run = -1; run < runs; run++) {
      const out = resolve(root, `${width}-${height}-${fps}-${renderer}-${run < 0 ? "warmup" : run}.mp4`);
      const metrics = await render({ input: entry, out, renderer, encoder: "libx264" });
      results.push({ width, height, fps, frames, renderer, run, warmup: run < 0,
        output_fps: frames / (metrics.end_to_end_ms / 1000),
        engine_cpu_percent_one_core: metrics.engine_resources
          ? metrics.engine_resources.cpu_total_us / (metrics.end_to_end_ms * 10) : null,
        metrics });
      await Bun.write(resolve(root, "results.json"), JSON.stringify(report, null, 2));
      console.error(`${width}x${height}@${fps} ${renderer} ${run < 0 ? "warmup" : run}: ${metrics.end_to_end_ms.toFixed(1)} ms`);
    }
  }
}
console.log(resolve(root, "results.json"));
