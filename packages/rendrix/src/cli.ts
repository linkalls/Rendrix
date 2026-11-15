#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { mkdir, mkdtemp, rm, link, rename } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { render, resolveEngine, type Encoder, type RenderOptions } from "./render";
import { inspectComposition } from "./inspect";
import type { Renderer } from "./index";
try {
  const {positionals,values}=parseArgs({args:Bun.argv.slice(2),allowPositionals:true,strict:true,options:{
    font:{type:"string",multiple:true},encoder:{type:"string"},"raw-frames":{type:"string"},out:{type:"string"},
    renderer:{type:"string",default:"cpu"},engine:{type:"string"},stills:{type:"string"},frames:{type:"string"},
    start:{type:"string"},end:{type:"string"},frame:{type:"string"},width:{type:"string"},height:{type:"string"},fps:{type:"string"},
    draft:{type:"string"},"duration-in-frames":{type:"string"},props:{type:"string"},overwrite:{type:"boolean",default:false},quiet:{type:"boolean",default:false},"timeout-ms":{type:"string"}
  }});
  const number=(value:string|undefined)=>value===undefined?undefined:Number(value);
  const inputProps=values.props?await Bun.file(values.props).json():{};
  if(!inputProps||Array.isArray(inputProps)||typeof inputProps!=="object")throw new Error("--props requires a JSON object file");
  if(positionals[0]==="doctor"&&positionals.length===1){
    const child=Bun.spawn([await resolveEngine(values.engine),"doctor"],{stdout:"inherit",stderr:"inherit"});
    process.exitCode=await child.exited;
  }else if(positionals[0]==="inspect"&&positionals.length===2){
    console.log(JSON.stringify(await inspectComposition(positionals[1],inputProps),null,2));
  }else{
    if(!["render","frame"].includes(positionals[0])||positionals.length!==2||!values.out)
      throw new Error("Usage: bun run rendrix render INPUT.tsx --out FILE.mp4 [--start N --end N] [--draft 0.5] [--props FILE.json] [--overwrite]; frame INPUT.tsx --frame N --out FILE.png; inspect INPUT.tsx; doctor");
    const controller=new AbortController();
    const cancel=()=>controller.abort(new Error("Render cancelled"));
    process.on("SIGINT",cancel);process.on("SIGTERM",cancel);
    let last=0;
    const options:RenderOptions={input:positionals[1],out:values.out,renderer:values.renderer as Renderer,encoder:values.encoder as Encoder|undefined,
      engine:values.engine,fonts:values.font,stills:values.stills,rawFrames:values["raw-frames"],frames:number(values.frames),
      startFrame:number(values.start),endFrame:number(values.end),width:number(values.width),height:number(values.height),fps:number(values.fps),durationInFrames:number(values["duration-in-frames"]),
      draftScale:number(values.draft),inputProps,overwrite:values.overwrite,signal:controller.signal,timeoutMs:number(values["timeout-ms"]),
      onProgress:values.quiet?undefined:p=>{if(p.elapsedMs-last>=500||p.completedFrames===p.totalFrames){
        console.error(`${p.completedFrames}/${p.totalFrames} frames | ${(p.elapsedMs/1000).toFixed(1)}s | ${p.fps.toFixed(1)} fps`);last=p.elapsedMs;}}
    };
    try{
      if(positionals[0]==="frame"){
        const out=resolve(values.out);
        if(!out.toLowerCase().endsWith(".png"))throw new Error("frame output must be .png");
        if(!values.overwrite&&await Bun.file(out).exists())throw new Error("Output exists; use --overwrite");
        await mkdir(dirname(out),{recursive:true});
        const temporary=await mkdtemp(join(dirname(out),".rendrix-preview-"));
        try{
          await render({...options,out:join(temporary,"preview.mp4"),stills:temporary,startFrame:number(values.frame)??0,endFrame:undefined,frames:1,overwrite:false});
          if(values.overwrite)await rename(join(temporary,"00000.png"),out);else await link(join(temporary,"00000.png"),out);
          console.log(JSON.stringify({complete:true,frame:number(values.frame)??0,out}));
        }finally{await rm(temporary,{recursive:true,force:true});}
      }else console.log(JSON.stringify(await render(options),null,2));
    }finally{process.off("SIGINT",cancel);process.off("SIGTERM",cancel);}
  }
}catch(error){console.error(error instanceof Error?error.message:error);process.exitCode=1;}
