import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdtemp, stat, rm} from "node:fs/promises";
import {cpus, tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {render} from "../packages/rendrix/src/render";

const width = 640, height = 360, fps = 30, frames = 72;
const engine = resolve(process.env.RENDRIX_ENGINE ?? "target/release/rendrix-engine");
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const root = await mkdtemp(join(tmpdir(),"rendrix-lookahead-bench-"));
const saved = process.env.RENDRIX_FRAME_LOOKAHEAD;
const warmup = 2, pairs = Number(process.env.RENDRIX_LOOKAHEAD_PAIRS ?? 5);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 15) throw Error("Expected 1–15 test pairs");
const median = (a: number[]) => {const s=[...a].sort((x,y)=>x-y);return (s[Math.floor((s.length-1)/2)]!+s[Math.ceil((s.length-1)/2)]!)/2;};
function command(args: string[]) {
  const p = Bun.spawnSync([ffmpeg,"-v","error",...args],{stdout:"pipe",stderr:"pipe",timeout:60_000});
  if (!p.success) throw Error(p.stderr.toString());return p.stdout;
}
async function digest(path: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
try {
  command(["-f","lavfi","-i","sine=f=660:sample_rate=48000:d=2.4","-ac","2","-c:a","pcm_s16le",join(root,"bed.wav")]);
  const entry = join(root,"entry.jsx");
  await Bun.write(entry,`
import React from "react";
import {AbsoluteFill, Composition, Html5Audio, registerRoot, staticFile, useCurrentFrame} from "remotion";
function Scene({dense}) {
  const frame=useCurrentFrame(), size=dense?20:4, count=dense?240:12;
  return <AbsoluteFill style={{background:"#081a2a", color:"#fff"}}>
    <Html5Audio src={staticFile("bed.wav")} />
    {Array.from({length:count},(_,i)=>{
      const x=(i%size)*(600/size)+20+Math.round(Math.sin(frame/12+i)*3);
      return <div key={i} style={{position:"absolute",left:x,top:42+Math.floor(i/size)*(dense?23:78),
        width:dense?25:128,height:dense?18:65,borderRadius:dense?3:8,
        backgroundColor:"hsl("+((i*17+frame*2)%360)+", 55%, 31%)",
        fontSize:dense?10:18}}>{i%3===0 ? String(i+1) : ""}</div>;
    })}
    <div style={{position:"absolute", left:22, top:10, fontSize:22}}>LIVE RECAP • {frame+1}</div>
  </AbsoluteFill>;
}
registerRoot(()=> <><Composition id="Cards" width={640} height={360} fps={30} durationInFrames={72}
  component={Scene} defaultProps={{dense:true}}/><Composition id="Intro" width={640} height={360} fps={30}
  durationInFrames={72} component={Scene} defaultProps={{dense:false}}/></>);
`);
  const data: Record<string,unknown> = {};
  for (const composition of ["Intro","Cards"]) {
    const rows = { off:[] as number[], on:[] as number[], off_js:[] as number[], on_js:[] as number[] };
    let checksum = "";
    for (let i = 0; i < warmup+pairs; i++) {
      for (const mode of i%2===0 ? ["off","on"] as const : ["on","off"] as const) {
        process.env.RENDRIX_FRAME_LOOKAHEAD = mode==="on" ? "1" : "0";
        const out = join(root,"output.mp4"), rawFrames=join(root,"output.rgba");
        const t = performance.now();
        const report = await render({input:entry,composition,out,engine,renderer:"cpu",rawFrames,
          remotionEntry:true,publicDir:root,crf:18,x264Preset:"veryfast"});
        const ms=performance.now()-t;
        const streams=report.probe.streams;
        if (report.backend!=="cpu" || report.frames!==frames || report.lookahead_frames !== (mode==="on"?frames-1:undefined) ||
            streams?.[0]?.codec_name!=="h264" || streams?.[1]?.codec_name!=="aac" ||
            (await stat(rawFrames)).size !== width*height*4*frames) throw Error("Unexpected render report: "+JSON.stringify(report));
        const pcm=command(["-i",out,"-map","0:a:0","-f","s16le","pipe:1"]);
        if (!pcm.length) throw Error("No audio");
        const hash=[await digest(rawFrames),createHash("sha256").update(pcm).digest("hex"),await digest(out)].join(" ");
        if (checksum && hash!==checksum) throw Error("Pixels, audio, or MP4 bytes changed");
        checksum=hash;
        if (i>=warmup) {rows[mode].push(ms); rows[mode==="on"?"on_js":"off_js"].push(report.js_ms);}
      }
    }
    data[composition]={checksums:checksum,medians_ms:Object.fromEntries(Object.entries(rows).map(([k,v])=>[k,median(v)])),samples_ms:rows};
  }
  console.log(JSON.stringify({cpu:cpus()[0]?.model,logical_cores:cpus().length,bun:Bun.version,width,height,fps,frames,warmup,pairs,data},null,2));
} finally {
  if (saved === undefined) delete process.env.RENDRIX_FRAME_LOOKAHEAD;
  else process.env.RENDRIX_FRAME_LOOKAHEAD = saved;
  await rm(root,{recursive:true,force:true});
}
