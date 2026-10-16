import "./lock";
import { mkdir,copyFile,readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { bundle } from "@remotion/bundler";
import { resolveEngine } from "../packages/rendrix/src/render";
import { assets } from "../examples/production-showcase/generate";
export {};
if(process.platform!=="win32")throw new Error("Tree resource harness currently Windows-only; render/validation work separately on Linux");
const root=resolve("artifacts/production-benchmark");await mkdir(root,{recursive:true});
const kinds=(process.env.RENDRIX_PRODUCTION_KINDS??"native,remotion").split(",");
let serveUrl="";
if(kinds.includes("remotion")){
  const publicDir=resolve(root,"public");await mkdir(`${publicDir}/assets`,{recursive:true});
  for(const file of await readdir(assets))await copyFile(`${assets}/${file}`,`${publicDir}/assets/${file}`);
  await copyFile(process.env.RENDRIX_JAPANESE_FONT??"C:/Windows/Fonts/YuGothM.ttc",`${publicDir}/CJK.ttc`);
  await copyFile("assets/Roboto.ttf",`${publicDir}/Roboto.ttf`);
  serveUrl=await bundle({entryPoint:resolve("benchmarks/remotion-production-root.tsx"),publicDir});
}
const results:Record<string,unknown>[]=[];
const report={date:new Date().toISOString(),baseline:"628b809 historical nonmedia evidence preserved separately; media baseline is this implementation",bun:Bun.version,
  engine_sha256:new Bun.CryptoHasher("sha256").update(await Bun.file(await resolveEngine()).arrayBuffer()).digest("hex"),
  settings:{width:1080,height:1920,fps:30,frames:900,codec:"h264",audio:"aac192k/48k/stereo",crf:18,preset:"veryfast",encoder_threads:2},
  font_sha256:new Bun.CryptoHasher("sha256").update(await Bun.file(process.env.RENDRIX_JAPANESE_FONT??"C:/Windows/Fonts/YuGothM.ttc").arrayBuffer()).digest("hex"),
  assets:Object.fromEntries(await Promise.all((await readdir(assets)).map(async name=>[name,new Bun.CryptoHasher("sha256").update(await Bun.file(`${assets}/${name}`).arrayBuffer()).digest("hex")]))),
  sampling:"One excluded warmup plus three measured exports per engine, alternating engine order each round; no concurrent compiler/render benchmarks. Process-tree sampler overhead applies to both.",results};
for(let run=-1;run<3;run++)for(const kind of (run%2===0?[...kinds].reverse():kinds)){
  const id=`${kind}-${run<0?"warmup":run}`,out=resolve(root,`${id}.mp4`);
  const child=Bun.spawn([process.execPath,"benchmarks/production-worker.ts",kind,out,serveUrl],{stdin:"pipe",stdout:"pipe",stderr:"inherit",env:{...process.env}});
  const reader=child.stdout.getReader();let text="";
  while(!text.includes("\n")){const chunk=await reader.read();if(chunk.done)throw new Error("Worker failed preparing export");text+=new TextDecoder().decode(chunk.value);}
  if(!JSON.parse(text.trim()).ready)throw new Error("Worker not ready");
  const ready=resolve(root,`${id}.ready`),stop=resolve(root,`${id}.stop`),resources=resolve(root,`${id}-resources.json`);
  if(await Bun.file(ready).exists()||await Bun.file(stop).exists())throw new Error(`Benchmark files exist: ${id}; use a fresh result directory`);
  const monitor=Bun.spawn(["powershell.exe","-NoProfile","-File","scripts/measure-process-tree.ps1","-RootProcessId",String(child.pid),"-Output",resources,"-Ready",ready,"-StopFile",stop],{stdout:"inherit",stderr:"inherit"});
  try{
    const wait=performance.now();while(!await Bun.file(ready).exists()){if(performance.now()-wait>30000)throw new Error("Resource sampler not ready");await new Promise(r=>setTimeout(r,25));}
    await child.stdin.end();text="";
    while(true){const chunk=await reader.read();if(chunk.done)break;text+=new TextDecoder().decode(chunk.value);}
    if(await child.exited!==0)throw new Error(`Export failed: ${kind}`);
  }finally{await Bun.write(stop,"stop");if(await monitor.exited!==0)throw new Error("Resource sampler failed");if(child.exitCode===null)child.kill();}
  const metrics=JSON.parse(text),tree=JSON.parse((await Bun.file(resources).text()).replace(/^\uFEFF/,""));
  const wall_ms=metrics.wall_ms??metrics.end_to_end_ms;
  results.push({kind,run,warmup:run<0,wall_ms,out,metrics,tree,sampled_cpu_percent_one_core:tree.sampled_cpu_ms/wall_ms*100});
  await Bun.write(`${root}/results.json`,JSON.stringify(report,null,2));
  console.error(`${id}: ${(wall_ms/1000).toFixed(3)}s; tree private ${(tree.peak_summed_private_commit_bytes/1048576).toFixed(1)}MiB`);
}
