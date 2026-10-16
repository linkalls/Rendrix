import { generateShowcaseAssets } from "./generate";
import { render } from "../../packages/rendrix/src/render";
import { resolve } from "node:path";
const build=Bun.spawn(["cargo","build","--release","--locked"],{stdout:"inherit",stderr:"inherit"});
if(await build.exited!==0)throw new Error("CPU release build failed");
await generateShowcaseAssets();
const result=await render({input:resolve(import.meta.dir,"index.tsx"),out:resolve("artifacts/production-showcase/showcase.mp4"),renderer:"cpu",overwrite:false,
  onProgress:p=>{if(p.completedFrames%30===0)console.error(`${p.completedFrames}/900 ${(p.elapsedMs/1000).toFixed(1)}s ${p.fps.toFixed(1)}fps`);}});
await Bun.write("artifacts/production-showcase/render.json",JSON.stringify(result,null,2));
console.log(result.out);
