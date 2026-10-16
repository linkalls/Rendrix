import { test, expect } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { AudioClip, Sequence, frameData } from "../packages/rendrix/src/index";
import { render } from "../packages/rendrix/src/render";

test("audio declarations follow nested local frames and validate gain",()=>{
  const config={width:64,height:48,fps:30,durationInFrames:900};
  const Scene=()=> <Sequence from={10}><AudioClip src="sound.wav" from={5} durationInFrames={30} volume={f=>f/30} fadeInFrames={3}/></Sequence>;
  expect(frameData(Scene,config,14).audio).toEqual([]);
  const audio=frameData(Scene,config,20).audio;
  expect(audio[0].frame).toBe(5);
  expect(audio[0].gain).toBe(5/30);
  expect(()=>frameData(()=> <AudioClip src="a.wav" durationInFrames={1} volume={NaN}/>,config,0)).toThrow();
});

test.skipIf(!process.env.RENDRIX_ENGINE)("AAC mix has sample-rate conversion, leading/tail silence and <= one-frame sync through 30 seconds",async()=>{
  const root=resolve(`artifacts/audio-test-${Date.now()}`);
  await mkdir(root,{recursive:true});
  const ffmpeg=process.env.RENDRIX_FFMPEG??"ffmpeg";
  async function run(args:string[],raw?:Uint8Array) {
    const child=Bun.spawn([ffmpeg,...args],{stdin:raw?"pipe":"ignore",stdout:"pipe",stderr:"pipe"});
    const output=new Response(child.stdout).arrayBuffer(),errors=new Response(child.stderr).text();
    if(raw){child.stdin!.write(raw);await child.stdin!.end();}
    if(await child.exited!==0)throw new Error(await errors);
    await errors;
    return await output;
  }
  try {
    // 32kHz mono, two known 1kHz bursts; no copyright-bearing recordings.
    const samples=new Float32Array(32000);
    for(let n=0;n<samples.length;n++) {
      const time=n/32000;
      samples[n]=(time<0.06||(time>=0.5&&time<0.56))?Math.sin(2*Math.PI*1000*time)*0.7:0;
    }
    await run(["-v","error","-y","-f","f32le","-ar","32000","-ac","1","-i","pipe:0","-c:a","pcm_s16le",resolve(root,"音声.wav")],new Uint8Array(samples.buffer));
    await Bun.write(resolve(root,"scene.tsx"),`import {AudioClip,useCurrentFrame} from "rendrix";
      export const config={width:64,height:48,fps:30,durationInFrames:900};
      export default function Scene(){return <div style={{width:64,height:48,background:useCurrentFrame()%2?"red":"blue"}}>
        <AudioClip src="音声.wav" durationInFrames={3} volume={0.5}/>
        <AudioClip src="音声.wav" from={15} durationInFrames={30} volume={0.5} fadeOutFrames={3}/>
        <AudioClip src="音声.wav" from={885} durationInFrames={15} volume={0.5}/>
        <AudioClip src="not-read-when-muted.wav" durationInFrames={900} muted/>
      </div>}`);
    const result=await render({input:resolve(root,"scene.tsx"),out:resolve(root,"sync.mp4"),renderer:"cpu"});
    expect(result.frames).toBe(900);
    expect(result.audio.sources).toBe(1);
    expect(result.audio.clipped_samples).toBe(0);
    expect(result.probe.streams.find((s:any)=>s.codec_type==="audio").codec_name).toBe("aac");
    const raw=await run(["-v","error","-i",result.out,"-map","0:a:0","-ac","1","-ar","48000","-f","f32le","-"]);
    const decoded=new Float32Array(raw);
    const rms=(start:number,duration=0.01)=> {
      const values=decoded.subarray(Math.round(start*48000),Math.round((start+duration)*48000));
      return Math.sqrt(values.reduce((sum,x)=>sum+x*x,0)/values.length);
    };
    expect(decoded.length/48000).toBeGreaterThanOrEqual(30);
    expect(decoded.length/48000).toBeLessThan(30+1/30);
    for(const expected of [0,0.5,1,29.5]) {
      const onset=Array.from({length:9},(_,i)=>Math.max(0,expected-0.04+i*0.01)).find(time=>rms(time)>0.08);
      expect(onset).toBeDefined();
      expect(Math.abs(onset!-expected)).toBeLessThanOrEqual(1/30);
    }
    expect(rms(0.3)).toBeLessThan(0.001);
    expect(rms(10)).toBeLessThan(0.001);
    expect(rms(29.9)).toBeLessThan(0.001);
    // Repeat export must preserve the entire decoded A/V stream.
    const repeat=await render({input:resolve(root,"scene.tsx"),out:resolve(root,"repeat.mp4"),renderer:"cpu"});
    const hashes=[];
    for(const file of [result.out,repeat.out]) hashes.push(new TextDecoder().decode(await run(["-v","error","-i",file,"-map","0:v:0","-map","0:a:0","-f","framemd5","-"])));
    expect(hashes[0]).toBe(hashes[1]);
    expect(await Array.fromAsync(new Bun.Glob("*.partial.*").scan(root))).toEqual([]);
    expect(await Array.fromAsync(new Bun.Glob("*.audio.f32").scan(root))).toEqual([]);
    // Preserve machine-readable timing and sync evidence, not generated media.
    await Bun.write("artifacts/production-audio-validation.json",JSON.stringify({result,repeat,sync_tolerance_seconds:1/30,checked_onsets_seconds:[0,0.5,1,29.5],decoded_samples:decoded.length,repeat_hash_equal:true},null,2));
  } finally { await rm(root,{recursive:true,force:true}); }
},120000);
