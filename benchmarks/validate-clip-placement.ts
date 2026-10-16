import { resolve } from "node:path";
export {};
const input=Bun.argv[2]??"artifacts/production-benchmark/native-0.mp4";
const results=[];
for(const [compositionFrame,sourceName,expectedFrame] of [[120,"clip-a.mp4",60],[600,"clip-b.mp4",168]] as const){
  const candidates=[];
  for(const frame of [expectedFrame-1,expectedFrame,expectedFrame+1]){
    const child=Bun.spawn([process.env.RENDRIX_FFMPEG??"ffmpeg","-hide_banner","-i",input,"-i",resolve("examples/production-showcase/assets",sourceName),
      "-filter_complex",`[0:v]select=eq(n\\,${compositionFrame}),crop=952:536:64:270,setpts=PTS-STARTPTS[n];[1:v]select=eq(n\\,${frame}),format=rgba,scale=952:536:flags=bilinear,setpts=PTS-STARTPTS[s];[n][s]ssim`,
      "-frames:v","1","-an","-f","null","-"],{stdout:"ignore",stderr:"pipe"});
    const error=await new Response(child.stderr).text();if(await child.exited!==0)throw new Error(error);
    const score=Number(error.match(/All:([\d.]+)/)?.[1]);if(!Number.isFinite(score))throw new Error("Missing SSIM");
    candidates.push({frame,ssim:score});
  }
  const best=[...candidates].sort((a,b)=>b.ssim-a.ssim)[0];
  if(best.frame!==expectedFrame||best.ssim<0.98)throw new Error(`Clip placement mismatch: ${JSON.stringify(candidates)}`);
  results.push({compositionFrame,sourceName,expectedFrame,candidates,selected:best.frame});
}
await Bun.write("artifacts/production-showcase/clip-placement.json",JSON.stringify({input,results,boundary:"Native video ROI compared with previous/exact/next source frames, bilinear reference; validates source phase without requiring identical renderer sampling"},null,2));
console.log(results);
