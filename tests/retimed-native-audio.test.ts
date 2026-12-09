import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { AudioClip, frameData, Sequence } from "rendrix";
import { RemotionAudio } from "../packages/rendrix/src/remotion-audio";

const config = { width:64,height:32,fps:25,durationInFrames:10 };

test("frame-aligned retimed audio composes rates, trims and callback time", () => {
  const gain = (frame: number) => frame / 10;
  const scene = () => h(Sequence,{from:2,playbackRate:.5,durationInFrames:4},
    h(RemotionAudio,{src:"tone.wav",trimBefore:1,trimAfter:5,preservePitch:false,volume:gain}));
  expect(frameData(scene,config,1).audio).toEqual([]);
  expect(frameData(scene,config,3).audio[0]).toMatchObject({
    frame:1,duration:8,gain:.05,trim:{numerator:1,denominator:25},
    tempo:{rate:.5,varispeed:true,end:{numerator:5,denominator:25}},
  });
  const nested = () => h(Sequence,{playbackRate:.5},h(Sequence,{playbackRate:2},
    h(AudioClip,{src:"tone.wav",durationInFrames:8,fadeInFrames:2})));
  expect(frameData(nested,config,3).audio[0]).toMatchObject({frame:3,duration:8,fade_in:2});
  expect(frameData(nested,config,3).audio[0]?.tempo).toBeUndefined();
  const combined = () => h(Sequence,{playbackRate:.5},h(RemotionAudio,
    {src:"tone.wav",playbackRate:2,trimBefore:1,trimAfter:5}));
  expect(frameData(combined,config,1).audio[0]).toMatchObject({
    frame:1,duration:4,trim:{numerator:1,denominator:25},
  });
  expect(frameData(combined,config,1).audio[0]?.tempo).toBeUndefined();
  const repeating = () => h(Sequence,{loop:true,playbackRate:2,durationInFrames:4},
    h(AudioClip,{src:"tone.wav",durationInFrames:4}));
  expect(frameData(repeating,config,2).audio[0]).toMatchObject({frame:0,duration:2,tempo:{rate:2}});
  const invalid = (rate:number, length:number, loop?:boolean) => () => h(Sequence,{playbackRate:rate,durationInFrames:4},
    h(RemotionAudio,{src:"tone.wav",durationInFrames:length,loop}));
  expect(() => frameData(invalid(2,3),config,0)).toThrow("boundaries on whole output frames");
  expect(() => frameData(invalid(.25,4),config,1)).toThrow("between 0.5 and 2");
  expect(() => frameData(invalid(.5,4,true),config,1)).toThrow("own audible loop");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("retimed audible video matches clip-rate audio and video, including decoded MP4 pitch", async () => {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-retimed-audio-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const frames = Uint8Array.from(Array.from({length:14*32*16}, (_,p) => p < 3*32*16 ? [255,0,0] : [0,255,0]).flat());
    const source = join(dir,"clip.mp4"), entry = join(dir,"entry.jsx");
    function run(cmd:string[],stdin?:Uint8Array) {
      const r = Bun.spawnSync(cmd,stdin ? { stdin } : {});
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout;
    }
    run([ffmpeg,"-v","error","-f","rawvideo","-pix_fmt","rgb24","-video_size","32x16","-framerate","25","-i","pipe:0",
      "-f","lavfi","-i","sine=frequency=800:sample_rate=48000:duration=0.56","-map","0:v:0","-map","1:a:0",
      "-c:v","libx264","-c:a","aac","-ac","2","-shortest",source],frames);
    await Bun.write(entry,`
      import {AbsoluteFill,Composition,OffthreadVideo,Sequence,registerRoot,staticFile} from "remotion";
      const src=staticFile("clip.mp4");
      const Clip=({rate})=><OffthreadVideo src={src} trimBefore={1} trimAfter={5} playbackRate={rate} preservePitch={false}/>;
      const Parent=()=><AbsoluteFill style={{background:"black"}}><Sequence from={2} durationInFrames={4} playbackRate={.5}><Clip rate={1}/></Sequence></AbsoluteFill>;
      const Media=()=><AbsoluteFill style={{background:"black"}}><Sequence from={2} durationInFrames={8}><Clip rate={.5}/></Sequence></AbsoluteFill>;
      registerRoot(()=><><Composition id="Parent" component={Parent} width={32} height={16} fps={25} durationInFrames={10}/>
        <Composition id="Media" component={Media} width={32} height={16} fps={25} durationInFrames={10}/></>);
    `);
    const render = (id:string,out:string,...extra:string[]) => run([process.execPath,"packages/rendrix/src/cli.ts",
      "render",entry,id,out,"--renderer","cpu","--remotion-entry","--public-dir",dir,...extra]);
    const pcm = (path:string) => run([ffmpeg,"-v","error","-i",path,"-map","0:a:0","-f","s16le","-"]);
    const pa=join(dir,"parent.wav"), rb=join(dir,"reference.wav");
    render("Parent",join(dir,"parent.mp4"),"--separate-audio-to",pa);
    render("Media",join(dir,"reference.mp4"),"--separate-audio-to",rb);
    const a = pcm(pa), b = pcm(rb);
    expect(a.length).toBe(10 * 1920 * 4);
    expect(a).toEqual(b);
    expect(a.subarray(0,2*1920*4).every(v=>v===0)).toBe(true);

    const final = join(dir,"with-audio.mp4"), raw = join(dir,"frame-check.rgba");
    render("Parent",final,"--raw-frames",raw);
    const video = await readFile(raw);
    expect(video.length).toBe(10*32*16*4);
    function classify(f:number) {
      const p = (f*32*16 + 8*32 + 16)*4;
      return video[p]! > 200 ? "red" : video[p+1]! > 200 ? "green" : "black";
    }
    expect(Array.from({length:10},(_,i)=>classify(i))).toEqual([
      "black","black","red","red","red","red","green","green","green","green",
    ]);
    const decoded = pcm(final);
    function power(hz:number) {
      let re=0,im=0;
      for(let i=6000;i<12000;i++) {
        const sample=decoded.readInt16LE(i*4)/32768, a=2*Math.PI*hz*i/48000;
        re+=sample*Math.cos(a); im+=sample*Math.sin(a);
      }
      return re*re+im*im;
    }
    expect(power(400)).toBeGreaterThan(1000);
    expect(power(400)).toBeGreaterThan(50*power(800));
  } finally { await rm(dir,{recursive:true,force:true}); }
},60_000);
