export {};
const [kind,out,serveUrl]=Bun.argv.slice(2);
let execute:()=>Promise<unknown>;
if(kind==="native"){
  const {render}=await import("../packages/rendrix/src/render");
  execute=()=>render({input:"examples/production-showcase/index.tsx",out,renderer:"cpu",overwrite:false});
}else{
  const {renderMedia,selectComposition}=await import("@remotion/renderer");
  const browser=process.env.REMOTION_BROWSER;
  if(!browser)throw new Error("Set REMOTION_BROWSER to installed Chrome");
  const chromiumOptions={gl:"swangle" as const};
  const composition=await selectComposition({serveUrl,id:"Production",browserExecutable:browser,chromiumOptions});
  execute=async()=>{
    const commands:unknown[]=[],errors:string[]=[];
    const start=performance.now();
    await renderMedia({serveUrl,composition,codec:"h264",audioCodec:"aac",audioBitrate:"192k",sampleRate:48000,outputLocation:out,
      browserExecutable:browser,chromiumOptions,concurrency:3,imageFormat:"png",crf:18,x264Preset:"veryfast",pixelFormat:"yuv420p",
      ffmpegOverride:({type,args})=>{const adjusted=[...args.slice(0,-1),"-threads","2",args.at(-1)!];commands.push({type,args:adjusted});return adjusted;},
      onBrowserLog:log=>{if(log.type==="error")errors.push(log.text);}});
    if(errors.length)throw new Error(errors.join("\n"));
    return {out,wall_ms:performance.now()-start,ffmpeg_commands:commands,boundary:"renderMedia including media decode/mix/encode; excludes bundle/select/probe; 3 workers, swangle"};
  };
}
console.log(JSON.stringify({ready:true}));
await Bun.stdin.text();
console.log(JSON.stringify(await execute()));
