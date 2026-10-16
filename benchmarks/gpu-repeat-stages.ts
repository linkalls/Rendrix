// Correctness diagnostic, not a timing benchmark. Run after timed exports.
import "./lock";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { render } from "../packages/rendrix/src/render";
import { frameHtml } from "../packages/rendrix/src/index";
import { generateAssets } from "./generate-assets";
export {};
if(Bun.argv.includes("--check-report")){
  const report=await Bun.file("artifacts/production-gpu-repeat/results.json").json();
  const failures=report.results.filter((row:any)=>row.changed.length).length;
  console.error(`Strict raw repeat check: ${failures} exports differ; GPU determinism ${failures?"FAILED":"passed"}`);
  process.exit(failures?1:0);
}
const engine=process.env.RENDRIX_GPU_ENGINE;
if(!engine)throw new Error("Set RENDRIX_GPU_ENGINE to an already built GPU binary");
const root=resolve("artifacts/production-gpu-repeat");await mkdir(root,{recursive:true});
await generateAssets(resolve("artifacts/performance-assets"));
const input=resolve(root,"gallery.tsx");
await Bun.write(input,`import {WorkloadVideo} from "../../benchmarks/workloads";
  export const config={width:1280,height:720,fps:30,durationInFrames:150};
  export default function Scene(){return <WorkloadVideo kind="gallery" asset={i=>"../performance-assets/photo-"+i+".png"}/>}`);
const module=await import(input);
const htmlHashes=()=>Array.from({length:150},(_,frame)=>new Bun.CryptoHasher("sha256").update(frameHtml(module.default,module.config,frame)).digest("hex"));
const firstHtml=htmlHashes();
await Bun.write(resolve(root,"fixed-scene.html"),frameHtml(module.default,module.config,149));
async function rawHashes(path:string){
  const frames:string[]=[];let hash=new Bun.CryptoHasher("sha256"),remaining=1280*720*4;
  for await(const chunk of Bun.file(path).stream()){
    let cursor=0;
    while(cursor<chunk.length){const length=Math.min(remaining,chunk.length-cursor);hash.update(chunk.subarray(cursor,cursor+length));cursor+=length;remaining-=length;
      if(!remaining){frames.push(hash.digest("hex"));hash=new Bun.CryptoHasher("sha256");remaining=1280*720*4;}}
  }
  if(remaining!==1280*720*4||frames.length!==150)throw new Error("Incomplete raw capture");
  return frames;
}
const results:any[]=[];
for(const renderer of ["cpu","gpu","auto"] as const)for(let run=0;run<3;run++){
  const raw=resolve(root,`${renderer}-${run}.rgba`);
  const metrics=await render({input,out:resolve(root,`${renderer}-${run}.mp4`),renderer,engine,rawFrames:raw,overwrite:false});
  const hashes=await rawHashes(raw),reference=results.find(row=>row.renderer===renderer);
  const changed=reference?hashes.flatMap((hash,index)=>hash===reference.hashes[index]?[]:[index]):[];
  let difference=null;
  if(changed.length){
    const frame=changed[0],size=1280*720*4;
    const a=new Uint8Array(await Bun.file(reference.raw).slice(frame*size,(frame+1)*size).arrayBuffer());
    const b=new Uint8Array(await Bun.file(raw).slice(frame*size,(frame+1)*size).arrayBuffer());
    let sum=0,max=0,count=0,minX=1280,minY=720,maxX=0,maxY=0;
    for(let i=0;i<size;i+=4){let delta=0;for(let c=0;c<3;c++){const d=Math.abs(a[i+c]-b[i+c]);sum+=d;max=Math.max(max,d);delta=Math.max(delta,d);}
      if(delta){count++;const x=i/4%1280,y=Math.floor(i/4/1280);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}}
    difference={frame,rgb_mae:sum/(1280*720*3),max,different_pixels:count,bounds:[minX,minY,maxX,maxY]};
  }
  const html_identical=JSON.stringify(firstHtml)===JSON.stringify(htmlHashes());
  results.push({renderer,run,raw,hashes,changed,first_difference:difference,html_identical,backend:metrics.backend,media_cache:metrics.resource_cache});
  await Bun.write(`${root}/results.json`,JSON.stringify({date:new Date().toISOString(),html_sha256:firstHtml,results,
    boundary:"Repeated complete raw RGBA captured before encoder; independent repeated SSR hashes. Earliest divergent observed boundary is raster/readback if HTML and CPU remain stable. Layout command binary hashes and driver internals are not instrumented; cause is not claimed isolated."},null,2));
  console.error(`${renderer}/${run}: ${changed.length} divergent raw frames`);
}
if(results.some(row=>row.changed.length))process.exitCode=1;
