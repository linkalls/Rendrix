// Alternate identical exports between executables to reduce thermal/time drift.
import "./lock";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { render, resolveEngine } from "../packages/rendrix/src/render";
export {};
const before = process.env.RENDRIX_BASELINE_ENGINE;
if (!before) throw new Error("Set RENDRIX_BASELINE_ENGINE to the preserved release baseline");
const root = resolve("artifacts/performance/paired-stable");
await mkdir(root, { recursive: true });
const results: unknown[] = [];
const hashes = {
  before: new Bun.CryptoHasher("sha256").update(await Bun.file(before).arrayBuffer()).digest("hex"),
  after: new Bun.CryptoHasher("sha256").update(await Bun.file(await resolveEngine()).arrayBuffer()).digest("hex"),
};
for (const [width, height, runs] of [[1280, 720, 21], [3840, 2160, 21]]) {
const input = resolve(`artifacts/paired-intro-${width}.tsx`);
await Bun.write(input, `import Intro from "../examples/intro";
export const config={width:${width},height:${height},fps:30,durationInFrames:150};
export default function Video(){return <div style={{transform:"scale(${width/1280})",transformOrigin:"top left",width:1280,height:720}}><Intro markSrc="../examples/mark.png"/></div>}`);
for (let run = -1; run < runs; run++) for (const version of run % 2 === 0 ? ["before", "after"] : ["after", "before"]) {
  const metrics = await render({ input, out: `${root}/${width}-${version}-${run}.mp4`, renderer: "cpu", engine: version === "before" ? before : undefined });
  results.push({ width,height,fps:30,frames:150,renderer:version,run,warmup:run<0,metrics,
    engine_cpu_percent_one_core: metrics.engine_resources ? metrics.engine_resources.cpu_total_us/(metrics.end_to_end_ms*10) : null });
  await Bun.write(`${root}/results.json`, JSON.stringify({ date:new Date().toISOString(), warmups_per_version:1,
    order:"alternating AB/BA each pair", before_engine:before, engine_sha256:hashes, results }, null, 2));
  console.error(`${width} ${version} ${run}: ${metrics.end_to_end_ms.toFixed(1)}ms`);
}
}
