// Commit compact evidence; leave generated media, OS fonts and raw RGBA local.
import { mkdir,copyFile,readdir } from "node:fs/promises";
export {};
const root="docs/production-evidence";
await mkdir(root,{recursive:true});
async function copy(source:string,name:string){await copyFile(source,`${root}/${name}`);}
await copy("artifacts/production-benchmark/results.json","benchmark-raw.json");
await copy("artifacts/production-audio-validation.json","audio-sync.json");
await copy("artifacts/production-showcase/validation/results.json","showcase-repeat-01.json");
await copy("artifacts/production-showcase/validation-final/results.json","showcase-final-repeat-2.json");
await copy("artifacts/production-showcase/clip-placement.json","clip-placement.json");
await copy("artifacts/production-font-coverage.json","font-coverage.json");
for(const name of ["validation-remotion","validation-remotion-1","validation-remotion-2"])
  await copy(`artifacts/production-showcase/${name}/results.json`,`${name}.json`);
await copy("artifacts/performance/visual/production/metrics.json","remotion-visual.json");
await copy("artifacts/production-gpu-repeat/results.json","gpu-raw-repeat.json");
await copy("artifacts/production-gpu-repeat/fixed-recording-results.json","gpu-fixed-149.json");
if(await Bun.file("artifacts/production-gpu-fixed105/fixed-recording-results.json").exists())await copy("artifacts/production-gpu-fixed105/fixed-recording-results.json","gpu-fixed-105.json");
for(const [source,name] of [["artifacts/production-full-checks.log","checks.log"],["artifacts/production-gpu-repeat.log","gpu-repeat.log"],["artifacts/production-gpu-fixed.log","gpu-fixed.log"],["artifacts/production-gpu-strict-report.log","gpu-strict-report.log"]]){
  const log=await Bun.file(source).text();await Bun.write(`${root}/${name}`,log.replace(/[\t ]+$/gm,""));
}
for(const file of await readdir("artifacts/production-showcase/validation"))if(file.endsWith(".png"))await copy(`artifacts/production-showcase/validation/${file}`,`cpu-${file}`);
await copy("artifacts/performance/visual/production/remotion-02.png","remotion-frame-449.png");
const report=await Bun.file("artifacts/production-benchmark/results.json").json();
function stats(values:number[]){const sorted=[...values].sort((a,b)=>a-b),mean=values.reduce((a,b)=>a+b)/values.length;return{n:values.length,median:sorted[Math.floor(sorted.length/2)],min:sorted[0],max:sorted.at(-1),cv_percent:Math.sqrt(values.reduce((sum,x)=>sum+(x-mean)**2,0)/values.length)/mean*100,p95:null};}
const summary=Object.fromEntries(["native","remotion"].map(kind=>{
  const rows=report.results.filter((row:any)=>row.kind===kind&&!row.warmup);
  return[kind,{wall_ms:stats(rows.map((r:any)=>r.wall_ms)),tree_private_mib:stats(rows.map((r:any)=>r.tree.peak_summed_private_commit_bytes/1048576)),
    tree_working_set_mib:stats(rows.map((r:any)=>r.tree.peak_summed_working_set_bytes/1048576)),sampled_cpu_percent_one_core:stats(rows.map((r:any)=>r.sampled_cpu_percent_one_core))}];
}));
await Bun.write(`${root}/benchmark-summary.json`,JSON.stringify({date:report.date,summary,statistics:"Excluded one warmup, n3 medians/range/CV; no useful p95 at n3",resource_boundary:report.results[0].tree.boundary,
  cpu_caveat:"Last-observed process-lifetime CPU totals include worker preparation before export and miss unobserved short-lived children. Percent is an approximation, not isolated export utilization."},null,2));
