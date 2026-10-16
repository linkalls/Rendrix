import "./lock";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { render, resolveEngine } from "../packages/rendrix/src/render";
import type { Renderer } from "../packages/rendrix/src/index";
import { generateAssets } from "./generate-assets";
export {};
const before = process.env.RENDRIX_BASELINE_ENGINE;
if (!before) throw new Error("Set RENDRIX_BASELINE_ENGINE");
const after = await resolveEngine();
const root = resolve("artifacts/performance/paired-matrix");
await mkdir(root, { recursive:true });
await generateAssets(resolve("artifacts/performance-assets"));
const results: any[] = [];
const report = { date:new Date().toISOString(), bun:Bun.version, backend:process.env.WGPU_BACKEND,
  engine_sha256:{ before:new Bun.CryptoHasher("sha256").update(await Bun.file(before).arrayBuffer()).digest("hex"),
    after:new Bun.CryptoHasher("sha256").update(await Bun.file(after).arrayBuffer()).digest("hex") },
  sampling:"One excluded warmup per version/config; alternating AB/BA; 3 measured pairs, extended to 5 if either version has CV >10% after 3; all samples retained",
  encoder:"libx264",threads:2,preset:"veryfast",crf:18,results };
const cases = [
  ...[[1280,720,30],[1920,1080,30],[1920,1080,60],[3840,2160,30]].flatMap(([width,height,fps]) =>
    (["cpu","gpu","hybrid","auto"] as Renderer[]).map(renderer => ({ width,height,fps,renderer,workload:"intro",frames:fps*5 }))),
  ...["typography","gallery","dashboard"].map(workload => ({width:1280,height:720,fps:30,renderer:"cpu" as Renderer,workload,frames:workload==="dashboard"?450:150})),
];
function cv(rows: any[]) {
  const values = rows.map(r=>r.metrics.end_to_end_ms);
  const mean = values.reduce((a,b)=>a+b,0)/values.length;
  return Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/values.length)/mean;
}
for (const c of cases) {
  const name = `${c.workload}-${c.width}-${c.height}-${c.fps}-${c.renderer}`;
  const input = resolve(`artifacts/paired-${name}.tsx`);
  const component = c.workload === "intro" ? `<Intro markSrc="../examples/mark.png"/>`
    : `<WorkloadVideo kind="${c.workload}" asset={i=>"./performance-assets/photo-"+i+".png"}/>`;
  await Bun.write(input, `import Intro from "../examples/intro"; import {WorkloadVideo} from "../benchmarks/workloads";
    export const config={width:${c.width},height:${c.height},fps:${c.fps},durationInFrames:${c.frames}};
    export default function Video(){return <div style={{transform:"scale(${c.width/1280})",transformOrigin:"top left",width:1280,height:720}}>${component}</div>}`);
  const rows: any[] = [];
  let runs = 3;
  for (let run=-1;run<runs;run++) {
    for (const version of run%2===0 ? ["before","after"] : ["after","before"]) {
      const metrics = await render({input,out:`${root}/${name}-${version}-${run}.mp4`,renderer:c.renderer,engine:version==="before"?before:after});
      const row = {...c,version,run,warmup:run<0,metrics,
        engine_cpu_percent_one_core:metrics.engine_resources?metrics.engine_resources.cpu_total_us/(metrics.end_to_end_ms*10):null};
      results.push(row); rows.push(row);
      await Bun.write(`${root}/results.json`,JSON.stringify(report,null,2));
      console.error(`${name} ${version} ${run}: ${metrics.end_to_end_ms.toFixed(1)}ms`);
    }
    if(run===2 && ["before","after"].some(version=>cv(rows.filter(r=>!r.warmup&&r.version===version))>0.1)) runs=5;
  }
}
