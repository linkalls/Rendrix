import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { AudioClip, frameData, Sequence } from "rendrix";
import { RemotionAudio } from "../packages/rendrix/src/remotion-audio";
import { RemotionVideo } from "../packages/rendrix/src/remotion-video";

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
  expect(frameData(invalid(.5,4,true),config,1).audio[0]).toMatchObject({
    tempo:{rate:.5}, repeat:{rate:{numerator:1,denominator:2}},
  });
});

test("retimed media loops share a reduced native tempo and keep repeat/extend volume clocks", () => {
  const volume = (frame:number) => frame / 10;
  const props = {src:"clip.mp4",trimBefore:1,trimAfter:4,loop:true,playbackRate:1.5,volume};
  const audio = () => h(Sequence,{playbackRate:.5},h(RemotionAudio,props));
  const video = (behavior:"repeat"|"extend") => () => h(Sequence,{playbackRate:.5},
    h(RemotionVideo,{...props,loopVolumeCurveBehavior:behavior}));
  for (const scene of [audio,video("repeat")]) {
    const result = frameData(scene,config,5).audio[0];
    expect(result).toMatchObject({frame:5,gain:.05,tempo:{rate:.75},repeat:{rate:{numerator:3,denominator:4}}});
    expect(frameData(scene,config,4).audio[0]?.gain).toBe(0);
  }
  expect(frameData(video("extend"),config,5).audio[0]?.gain).toBe(.25);

  const ordinary = () => h(Sequence,{playbackRate:.8,durationInFrames:8},
    h(RemotionAudio,{...props,volume:1}));
  expect(frameData(ordinary,{...config,durationInFrames:12},1).audio[0]).toMatchObject({
    tempo:{rate:1.2},repeat:{rate:{numerator:6,denominator:5}},
  });
  const unit = () => h(Sequence,{playbackRate:.5},h(RemotionAudio,{...props,volume:1,playbackRate:2}));
  const normal = frameData(unit,config,3).audio[0];
  expect(normal?.tempo).toBeUndefined();
  expect(normal?.repeat).toEqual({end:{numerator:4,denominator:25}});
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

test.skipIf(!process.env.RENDRIX_ENGINE)("retimed native video and audio repeat together through fractional output-frame boundaries", async () => {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-retimed-repeat-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const colors = [[255,0,0],[0,255,0],[0,0,255],[255,255,0],[255,0,255],[0,255,255]];
    const pixels = Uint8Array.from(Array.from({length:12*32*16},(_,p)=>colors[Math.floor(p/512)%6]!).flat());
    const source = join(dir,"clip.mp4"), entry = join(dir,"entry.jsx");
    function run(cmd:string[],stdin?:Uint8Array) {
      const r = Bun.spawnSync(cmd,stdin ? { stdin } : {});
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout;
    }
    run([ffmpeg,"-v","error","-f","rawvideo","-pix_fmt","rgb24","-video_size","32x16","-framerate","25","-i","pipe:0",
      "-f","lavfi","-i","sine=frequency=837:sample_rate=48000:duration=0.48","-map","0:v:0","-map","1:a:0",
      "-c:v","libx264","-c:a","aac","-ac","2","-shortest",source],pixels);
    await Bun.write(entry,`
      import {AbsoluteFill,Composition,OffthreadVideo,Sequence,registerRoot,staticFile} from "remotion";
      const src=staticFile("clip.mp4");
      const Clip=({rate,natural=false})=><OffthreadVideo src={src} trimBefore={1} trimAfter={natural?undefined:6} playbackRate={rate} loop preservePitch={false}/>;
      const Parent=()=><AbsoluteFill style={{background:"black"}}><Sequence from={2} durationInFrames={7} playbackRate={.5}><Clip rate={1.5}/></Sequence></AbsoluteFill>;
      const Media=()=><AbsoluteFill style={{background:"black"}}><Sequence from={2} durationInFrames={14}><Clip rate={.75}/></Sequence></AbsoluteFill>;
      const NaturalParent=()=><Sequence from={2} durationInFrames={12} playbackRate={.5}><Clip rate={1.5} natural/></Sequence>;
      const NaturalMedia=()=><Sequence from={2} durationInFrames={24}><Clip rate={.75} natural/></Sequence>;
      registerRoot(()=><><Composition id="Parent" component={Parent} width={32} height={16} fps={25} durationInFrames={16}/>
        <Composition id="Media" component={Media} width={32} height={16} fps={25} durationInFrames={16}/>
        <Composition id="NaturalParent" component={NaturalParent} width={32} height={16} fps={25} durationInFrames={26}/>
        <Composition id="NaturalMedia" component={NaturalMedia} width={32} height={16} fps={25} durationInFrames={26}/></>);
    `);
    const render = (id:string) => {
      const wave = join(dir,id+".wav"), video = join(dir,id+".mp4");
      // Raw frames are incompatible with the sidecar option, so inspect decoded
      // MP4 pixels for visual comparison and the separately rendered lossless PCM.
      run([process.execPath,"packages/rendrix/src/cli.ts","render",entry,id,video,"--renderer","cpu",
        "--remotion-entry","--public-dir",dir,"--separate-audio-to",wave]);
      const frames = run([ffmpeg,"-v","error","-i",video,"-f","rawvideo","-pix_fmt","rgb24","-threads","1","-"]);
      const pcm = run([ffmpeg,"-v","error","-i",wave,"-f","s16le","-"]);
      return {frames,pcm};
    };
    const parent=render("Parent"), baseline=render("Media");
    expect(parent.frames.length).toBe(16*32*16*3);
    expect(parent.pcm.length).toBe(16*1920*4);
    expect(parent.frames).toEqual(baseline.frames);
    expect(parent.pcm).toEqual(baseline.pcm);
    const before = ((8*16+8)*32+16)*3, after = ((9*16+8)*32+16)*3;
    expect(parent.frames[before+2]!).toBeGreaterThan(220);
    expect(parent.frames[after+2]!).toBeLessThan(60);
    expect(parent.frames[after+1]!).toBeGreaterThan(220);
    // Five source frames / 0.75 at 25 fps is 12800 samples, i.e. 6⅔ video frames.
    // Both the first PCM cycle and the next are byte-identical around the exact restart.
    const audioStart=2*1920*4, period=12800*4;
    expect(parent.pcm.subarray(audioStart+period+160,audioStart+period+800))
      .toEqual(parent.pcm.subarray(audioStart+160,audioStart+800));
    const natural=render("NaturalParent"), naturalBaseline=render("NaturalMedia");
    expect(natural.frames).toEqual(naturalBaseline.frames);
    expect(natural.pcm).toEqual(naturalBaseline.pcm);
    expect(natural.pcm.length).toBe(26*1920*4);
  } finally { await rm(dir,{recursive:true,force:true}); }
},60_000);
