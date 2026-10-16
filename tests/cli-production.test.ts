import { test, expect } from "bun:test";
import { resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { render } from "../packages/rendrix/src/render";
import { inspectComposition } from "../packages/rendrix/src/inspect";

test.skipIf(!process.env.RENDRIX_ENGINE)("partial/draft/input-props/PNG/inspect and cancellation preserve outputs and reap encoder",async()=>{
  const root=resolve(`artifacts/cli-production-${Date.now()}`);await mkdir(root,{recursive:true});
  try{
    const input=resolve(root,"scene.tsx"),out=resolve(root,"result.mp4"),raw=resolve(root,"pixels.rgba");
    await Bun.write(input,`import {useCurrentFrame} from "rendrix";export const config={width:64,height:48,fps:30,durationInFrames:90000};
      export default function Scene({color="red"}){return <div style={{width:64,height:48,background:color}}>{useCurrentFrame()}</div>}`);
    const result=await render({input,out,renderer:"cpu",startFrame:20,endFrame:23,draftScale:0.5,inputProps:{color:"blue"},rawFrames:raw,overwrite:false});
    expect(result.frames).toBe(3);expect(result.start_frame).toBe(20);
    expect(result.probe.streams[0].width).toBe(32);expect(result.probe.streams[0].height).toBe(24);
    const pixels=new Uint8Array(await Bun.file(raw).arrayBuffer());
    expect([...pixels.slice((20*32+30)*4,(20*32+30)*4+3)]).toEqual([0,0,255]);
    const originalHash=new Bun.CryptoHasher("sha256").update(await Bun.file(out).arrayBuffer()).digest("hex");
    await expect(render({input,out,renderer:"cpu",frames:1,overwrite:false})).rejects.toThrow("exists");
    await expect(render({input,out:resolve(root,"timeout.mp4"),renderer:"cpu",frames:1,timeoutMs:1})).rejects.toThrow("deadline");
    const controller=new AbortController();let enginePid=0,encoderPid=0;
    await expect(render({input,out,renderer:"cpu",signal:controller.signal,onProgress:p=>{
      enginePid=p.enginePid;encoderPid=p.encoderPid;controller.abort(new Error("test cancellation"));
    }})).rejects.toThrow("test cancellation");
    expect(()=>process.kill(enginePid,0)).toThrow();
    expect(()=>process.kill(encoderPid,0)).toThrow();
    expect(new Bun.CryptoHasher("sha256").update(await Bun.file(out).arrayBuffer()).digest("hex")).toBe(originalHash);
    expect(await Array.fromAsync(new Bun.Glob("*.partial.*").scan(root))).toEqual([]);
    const cli=Bun.spawn([process.execPath,"packages/rendrix/src/cli.ts","frame",input,"--frame","22","--out",resolve(root,"preview.png"),"--renderer","cpu","--quiet"],{stdout:"pipe",stderr:"pipe",env:{...process.env}});
    const output=new Response(cli.stdout).text(),errors=new Response(cli.stderr).text();
    expect(await cli.exited).toBe(0);await errors;expect(JSON.parse(await output).frame).toBe(22);
    expect((await Bun.file(resolve(root,"preview.png")).arrayBuffer()).byteLength).toBeGreaterThan(100);
    const short=resolve(root,"short.tsx");await Bun.write(short,`export const config={width:64,height:48,fps:30,durationInFrames:1};export default function Scene(){return <img src="missing.png"/>}`);
    const inspected=await inspectComposition(short);expect(inspected.dependencies[0].exists).toBe(false);
  }finally{await rm(root,{recursive:true,force:true});}
},60000);
