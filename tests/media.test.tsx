import { test, expect } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { frameData, frameHtml, Loop, Sequence, VideoClip } from "../packages/rendrix/src/index";
import { mediaTrimEnd } from "../packages/rendrix/src/remotion-media-duration";
import { RemotionOffthreadVideo, RemotionVideo } from "../packages/rendrix/src/remotion-video";
import { render, withPreviewSession } from "../packages/rendrix/src/render";

test("VideoClip declares explicit rational time and never emits HTML5 playback", () => {
  const config = { width:64, height:48, fps:30, durationInFrames:30 };
  const Component = () => <VideoClip src="動画 space.mkv" from={2} durationInFrames={10} playbackRate={{numerator:3,denominator:2}} />;
  expect(frameHtml(Component,config,1)).not.toContain("rendrix-video:");
  const html=frameHtml(Component,config,2);
  expect(html).toContain("rendrix-video:");
  expect(html).not.toContain("<video");
  expect(()=>frameHtml(()=> <VideoClip src="a.mp4" durationInFrames={2} playbackRate={{numerator:1,denominator:0}}/>,config,0)).toThrow();
});

test("Remotion video declares native audio only when unmuted", () => {
  const config = { width: 64, height: 48, fps: 30, durationInFrames: 4 };
  expect(frameData(() => <RemotionVideo src="clip.mp4" volume={0.5} />, config, 0).audio[0])
    .toMatchObject({ src: "clip.mp4", video_audio: true, gain: 0.5 });
  expect(frameData(() => <RemotionVideo src="clip.mp4" muted />, config, 0).audio).toEqual([]);
  expect(() => frameHtml(() => <RemotionVideo src="clip.mp4" playbackRate={3} />, config, 0)).toThrow("muted");
  expect(() => frameHtml(() => <RemotionVideo src="clip.mp4" muted playbackRate={0} />, config, 0)).toThrow("playbackRate");
  expect(() => frameHtml(() => <RemotionVideo src="clip.mp4" muted playbackRate={1e-7} />, config, 0)).toThrow("rational range");
  expect(frameHtml(() => <RemotionVideo src="clip.mp4" muted loop />, config, 0)).toContain("repeat_trim");
  expect(() => frameHtml(() => <RemotionVideo src="clip.mp4" loop volume={() => 1} />, config, 0))
    .toThrow("repeating volume callback");
  expect(() => frameHtml(() => <RemotionVideo src="clip.mp4" muted trimBefore={3} trimAfter={3} />, config, 0)).toThrow("end after");
});

test("OffthreadVideo changes only the visual request when alpha is disabled", () => {
  const config = { width: 64, height: 48, fps: 30, durationInFrames: 4 };
  const renderMode = (transparent?: boolean) =>
    frameData(() => <RemotionOffthreadVideo src="clip.webm" volume={0.5} transparent={transparent} />, config, 0);
  const omitted = renderMode(), preserve = renderMode(true), opaque = renderMode(false);
  expect(omitted.html).toBe(preserve.html);
  expect(opaque.html).toContain("opaque_source");
  expect(opaque.audio).toEqual(preserve.audio);
  expect(() => renderMode("false" as never)).toThrow("transparent must be a boolean");
});

test("media duration caps the source window without extending a shorter trim end", () => {
  expect(mediaTrimEnd(8, undefined, 5)).toBe(13);
  expect(mediaTrimEnd(8, 10, 5)).toBe(10);
  expect(mediaTrimEnd(8, 20, 5)).toBe(13);
  expect(mediaTrimEnd(8, undefined, undefined)).toBeUndefined();
  expect(() => mediaTrimEnd(8, 8, 5)).toThrow("end after the start");
  for (const count of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER]) {
    expect(() => mediaTrimEnd(8, undefined, count)).toThrow("durationInFrames");
  }
});

const integration = test.skipIf(!process.env.RENDRIX_ENGINE);
async function command(args:string[], stdin?:Uint8Array) {
  const child=Bun.spawn(args,{stdin:stdin?"pipe":"ignore",stdout:"pipe",stderr:"pipe"});
  const out=new Response(child.stdout).arrayBuffer(), error=new Response(child.stderr).text();
  if(stdin) { child.stdin!.write(stdin); await child.stdin!.end(); }
  const code=await child.exited;
  const diagnostics=await error;
  if(code!==0) throw new Error(diagnostics);
  return new Uint8Array(await out);
}
integration("VFR video: exact PTS selection, overlap, out-of-order seeks, Unicode and failure cleanup", async()=>{
  const root=resolve(`artifacts/media-test-日本語 space-${Date.now()}`);
  await mkdir(root,{recursive:true});
  const ffmpeg=process.env.RENDRIX_FFMPEG??"ffmpeg";
  try {
    const colors=[[255,0,0],[0,255,0],[0,0,255],[255,255,0]];
    const raw=new Uint8Array(32*24*4*5);
    [...colors,colors[3]].forEach((rgb,f)=>{ for(let p=0;p<32*24;p++) raw.set([...rgb,255],(f*32*24+p)*4); });
    const source=resolve(root,"色 patterns.mp4");
    await command([ffmpeg,"-v","error","-y","-f","rawvideo","-pixel_format","rgba","-video_size","32x24","-framerate","4","-i","pipe:0",
      "-vf","settb=1/1000,setpts='if(eq(N,0),0,if(eq(N,1),40,if(eq(N,2),110,if(eq(N,3),250,500))))'","-fps_mode","passthrough","-enc_time_base","1:1000","-video_track_timescale","1000","-c:v","libx264rgb","-crf","0","-bf","0",source],raw);
    const entry=resolve(root,"entry.tsx"), pixels=resolve(root,"frames.rgba");
    await Bun.write(entry,`import {VideoClip} from "rendrix";
      export const config={width:64,height:48,fps:30,durationInFrames:9};
      export default function Scene(){return <div style={{width:64,height:48,background:"black"}}>
        <VideoClip src="色 patterns.mp4" durationInFrames={9} style={{position:"absolute",left:0,top:0,width:32,height:24}}/>
        <VideoClip src="色 patterns.mp4" from={3} durationInFrames={6} trimStart={{numerator:11,denominator:100}} style={{position:"absolute",left:32,top:0,width:32,height:24}}/>
      </div>}`);
    const result=await render({input:entry,out:resolve(root,"result.mp4"),renderer:"cpu",rawFrames:pixels});
    const videoOverride = process.env.RENDRIX_EXPERIMENT_RAW_VIDEO;
    expect(result.media.frame_transport).toBe(videoOverride === undefined || videoOverride === "1" ? "rgba" : "png");
    expect(result.media.cache_hits).toBeGreaterThan(0);
    expect(result.media.decoder_starts).toBeGreaterThan(0);
    expect(result.media.decoder_starts).toBeLessThan(9);
    const frames=new Uint8Array(await Bun.file(pixels).arrayBuffer());
    const pixel=(frame:number,x:number)=>[...frames.slice((frame*64*48+8*64+x)*4,(frame*64*48+8*64+x)*4+3)];
    for(const [f,index] of [0,0,1,1,2,2,2,2,3].entries()) expect(pixel(f,8)).toEqual(colors[index]);
    expect(pixel(2,40)).toEqual([0,0,0]);
    expect(pixel(3,40)).toEqual(colors[2]);
    await withPreviewSession({ input: entry, renderer: "cpu" }, async (session) => {
      for (const frame of [8, 0, 3]) {
        const out = resolve(root, `preview-${frame}.png`);
        await session.seek({ frame, out });
        const rgba = await command([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo",
          "-pix_fmt", "rgba", "-threads", "1", "pipe:1"]);
        const stride = 64 * 48 * 4;
        expect(rgba).toEqual(frames.slice(frame * stride, (frame + 1) * stride));
      }
    });
    const remotionEntry = resolve(root, "remotion.tsx");
    await Bun.write(remotionEntry, `import {Html5Video, OffthreadVideo, Composition, Sequence, registerRoot, staticFile} from "remotion";
      const style = (left) => ({position:"absolute",left,top:0,width:32,height:24});
      function Scene() {
        const src = staticFile("色 patterns.mp4");
        return <div style={{width:64,height:48,background:"black"}}><Sequence from={1}>
          <Html5Video muted src={src} trimBefore={3} trimAfter={9} durationInFrames={5} playbackRate={1.5} loop style={style(0)} />
          <OffthreadVideo muted src={src} startFrom={3} endAt={5} playbackRate={0.5} style={style(32)} />
        </Sequence></div>;
      }
      registerRoot(() => <Composition id="Video" component={Scene} width={64} height={48} fps={30} durationInFrames={6}/>);
    `);
    const compat = await render({input: remotionEntry, out:resolve(root,"compat.mp4"), renderer:"cpu",
      rawFrames:pixels, remotionEntry:true, publicDir:root});
    expect(compat.probe.streams).toHaveLength(1);
    expect(compat.media.sources).toBe(1);
    const compatible = new Uint8Array(await Bun.file(pixels).arrayBuffer());
    const black = [0,0,0];
    for (const [frame, [left, right]] of [
      [black, black], [colors[1], colors[1]], [colors[2], colors[2]],
      [colors[2], colors[2]], [colors[3], colors[2]], [colors[2], black],
    ].entries()) {
      for (const [x, expected] of [[8,left], [40,right]] as const) {
        const offset=(frame*64*48+8*64+x)*4;
        expect([...compatible.slice(offset,offset+3)]).toEqual(expected);
      }
    }
    await withPreviewSession({ input: remotionEntry, renderer: "cpu", remotionEntry: true, publicDir: root }, async session => {
      const stride = 64 * 48 * 4;
      for (const frame of [5, 1, 5]) {
        const out = resolve(root, `loop-preview-${frame}.png`);
        await session.seek({ frame, out });
        const rgba = await command([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo",
          "-pix_fmt", "rgba", "-threads", "1", "pipe:1"]);
        expect(rgba).toEqual(compatible.slice(frame * stride, (frame + 1) * stride));
      }
    });
    // A fresh output sequence requests media frames in reverse, not just CFR order.
    await Bun.write(resolve(root,"reverse.tsx"),`import {VideoClip,useCurrentFrame} from "rendrix";
      export const config={width:64,height:48,fps:30,durationInFrames:4};
      export default function Scene(){const f=useCurrentFrame();return <VideoClip src="色 patterns.mp4" durationInFrames={1} from={f} trimStart={{numerator:[25,11,4,0][f],denominator:100}} style={{width:64,height:48}}/>}`);
    const reverse=await render({input:resolve(root,"reverse.tsx"),out:resolve(root,"reverse.mp4"),renderer:"cpu",rawFrames:pixels});
    expect(reverse.media.decoder_starts).toBe(4);
    // Each cold seek reads the same ordinal, and all compression dependencies
    // still decode, even when the skipped prefix stays out of the RGBA pipe.
    expect(reverse.media.decoded_frames).toBe(10);
    expect(reverse.media.preroll_rgba_frames_avoided).toBe(process.env.RENDRIX_VIDEO_PREROLL === "0" ? 0 : 6);
    const reversed=new Uint8Array(await Bun.file(pixels).arrayBuffer());
    for(let f=0;f<4;f++) expect([...reversed.slice(f*64*48*4,f*64*48*4+3)]).toEqual(colors[3-f]);
    for (const [format, codec] of [["mov", "copy"], ["webm", "libvpx-vp9"]]) {
      const name = `source.${format}`;
      await command([ffmpeg, "-v", "error", "-i", source, "-an", "-c:v", codec, resolve(root, name)]);
      const input = resolve(root, `entry-${format}.tsx`);
      await Bun.write(input, `import { VideoClip } from "rendrix";
        export const config = { width: 64, height: 48, fps: 30, durationInFrames: 2 };
        export default function Scene() {
          return <VideoClip src="${name}" durationInFrames={2} style={{ width: 64, height: 48 }} />;
        }`);
      const output = await render({ input, out: resolve(root, `decoded-${format}.mp4`), renderer: "cpu", rawFrames: pixels });
      expect(output.media.sources).toBe(1);
      const [red, green, blue] = new Uint8Array(await Bun.file(pixels).slice(0, 3).arrayBuffer());
      expect(red).toBeGreaterThan(220);
      expect(green).toBeLessThan(30);
      expect(blue).toBeLessThan(30);
    }
    const protectedOut=resolve(root,"protected.mp4");
    await Bun.write(protectedOut,"sentinel");
    for(const src of ["missing.mp4","corrupt.mp4"]) {
      await Bun.write(resolve(root,"corrupt.mp4"),"invalid video");
      const bad=resolve(root,`${src}.tsx`);
      await Bun.write(bad,`import {VideoClip} from "rendrix"; export const config={width:64,height:48,fps:30,durationInFrames:1}; export default function Scene(){return <VideoClip src=${JSON.stringify(src)} durationInFrames={1}/>}`);
      await expect(render({input:bad,out:protectedOut,renderer:"cpu"})).rejects.toThrow();
      expect(await Bun.file(protectedOut).text()).toBe("sentinel");
    }
    expect(await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(root))).toEqual([]);
  } finally { await rm(root,{recursive:true,force:true}); }
},60000);

integration("scoped video audio preserves offsets, trim and pitch across cropped exports", async () => {
  const root = resolve(`artifacts/video-audio-${crypto.randomUUID()}`);
  await mkdir(root, { recursive: true });
  const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
  try {
    const source = resolve(root, "source.mkv");
    await command([ffmpeg, "-v", "error", "-f", "lavfi", "-itsoffset", "0.1", "-i",
      "color=c=red:s=64x48:r=30:d=1", "-f", "lavfi", "-itsoffset", "0.3", "-i",
      "sine=frequency=880:sample_rate=48000:duration=0.1", "-c:v", "libx264", "-bf", "0",
      "-c:a", "pcm_s16le", source]);
    await command([ffmpeg, "-v", "error", "-i", source, "-an", "-c:v", "copy", resolve(root, "silent.mkv")]);
    const entry = resolve(root, "entry.jsx");
    await Bun.write(entry, `import { Composition, OffthreadVideo, Sequence, registerRoot, staticFile } from "remotion";
      function Scene({file, muted, rate, loop, end = 14}) {
        return <Sequence from={1}><OffthreadVideo src={staticFile(file)} muted={muted} playbackRate={rate} loop={loop} trimBefore={2} trimAfter={end}/></Sequence>;
      }
      registerRoot(() => <Composition id="VideoAudio" component={Scene} width={64} height={48} fps={30}
        durationInFrames={33} defaultProps={{file:"source.mkv", muted:false, rate:1, loop:false}}/>);`);
    const options = { input: entry, out: resolve(root, "render.mp4"), remotionEntry: true, publicDir: root,
      engine: process.env.RENDRIX_ENGINE, renderer: "cpu" as const, startFrame: 2, endFrame: 15 };
    const result = await render(options);
    expect(result.probe.streams.map((stream: { codec_name: string }) => stream.codec_name)).toEqual(["h264", "aac"]);
    async function decodePcm() {
      const pcm = await command([ffmpeg, "-v", "error", "-i", options.out, "-map", "0:a:0", "-ac", "1",
        "-f", "f32le", "pipe:1"]);
      return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    }
    const peak = (samples: Float32Array, begin: number, end: number) =>
      Math.max(...samples.slice(begin * 48000, end * 48000).map(Math.abs));
    const samples = await decodePcm();
    expect(peak(samples, 0.02, 0.08)).toBeLessThan(0.01);
    expect(peak(samples, 0.16, 0.20)).toBeGreaterThan(0.04);
    expect(peak(samples, 0.24, 0.34)).toBeLessThan(0.01);
    await render({ ...options, inputProps: { rate: 0.5 } });
    const slow = await decodePcm();
    expect(peak(slow, 0.10, 0.17)).toBeLessThan(0.01);
    const tone = slow.slice(0.27 * 48000, 0.35 * 48000);
    expect(Math.max(...tone.map(Math.abs))).toBeGreaterThan(0.04);
    const crossings = tone.filter((sample, index) => index > 0 && sample >= 0 && tone[index - 1]! < 0).length;
    expect(crossings).toBeGreaterThan(67);
    expect(crossings).toBeLessThan(74);

    await render({ ...options, inputProps: { rate: 2 } });
    const fast = await decodePcm();
    expect(peak(fast, 0.04, 0.07)).toBeGreaterThan(0.04);
    expect(peak(fast, 0.12, 0.19)).toBeLessThan(0.01);
    await render({ ...options, endFrame: 33, inputProps: { loop: true } });
    const looped = await decodePcm();
    expect(peak(looped, 0.12, 0.18)).toBeGreaterThan(0.04);
    expect(peak(looped, 0.26, 0.46)).toBeLessThan(0.01);
    expect(peak(looped, 0.52, 0.58)).toBeGreaterThan(0.04);
    expect(peak(looped, 0.66, 0.86)).toBeLessThan(0.01);
    expect(peak(looped, 0.92, 0.98)).toBeGreaterThan(0.04);
    await render({ ...options, endFrame: 25, inputProps: { loop: true, rate: 1.5, end: 13 } });
    const fasterLoop = await decodePcm();
    for (const start of [0.07, 0.315, 0.56]) {
      expect(peak(fasterLoop, start, start + 0.03)).toBeGreaterThan(0.04);
      expect(peak(fasterLoop, start + 0.10, start + 0.16)).toBeLessThan(0.01);
    }
    for (const inputProps of [{ file: "silent.mkv" }, { file: "source.mkv", muted: true }]) {
      const silent = await render({ ...options, inputProps });
      expect(silent.probe.streams).toHaveLength(1);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("scoped video callback uses repeating fractional loop time or extended local time", () => {
  const config = {width:64,height:48,fps:30,durationInFrames:20};
  const prop = (behavior?: "repeat" | "extend", frame = 5) =>
    frameData(() => <RemotionVideo src="clip.mp4" loop trimBefore={2}
      trimAfter={6} playbackRate={1.5} loopVolumeCurveBehavior={behavior} volume={f => f / 10} />, config, frame).audio[0]?.gain;
  expect(prop()).toBeCloseTo(7 / 30, 12); // 5 - 4/1.5 = 7/3 frames.
  expect(prop("repeat", 8)).toBe(0);       // Exactly three cycles.
  expect(prop("extend")).toBe(0.5);
  expect(prop("extend", 8)).toBe(0.8);
});

test("enclosing Loop extends only the video volume clock, not the media frame", () => {
  const config = {width:64,height:48,fps:30,durationInFrames:20};
  const sample = (frame: number, behavior?: "repeat" | "extend") =>
    frameData(() => <Sequence from={2}><Loop durationInFrames={6} times={2}><Sequence from={1}>
      <RemotionVideo src="clip.mp4" trimBefore={1} loopVolumeCurveBehavior={behavior} volume={f => f / 10} />
    </Sequence></Loop></Sequence>, config, frame);
  const first = sample(4, "extend"), second = sample(10, "extend");
  expect(first.audio[0]).toMatchObject({frame:1, gain:0.1, trim:{numerator:1,denominator:30}});
  expect(second.audio[0]).toMatchObject({frame:1, gain:0.7});
  expect(second.html).toBe(first.html);
  expect(sample(10).audio[0]).toMatchObject({frame:1, gain:0.1});
  expect(sample(8, "extend").audio).toEqual([]);
  expect(sample(14, "extend").audio).toEqual([]);
});

integration("scoped video volume follows own and enclosing loops in a real MP4", async () => {
  const root = resolve(`artifacts/video-volume-${Date.now()}`);
  await mkdir(root, {recursive:true});
  const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
  try {
    await command([ffmpeg, "-v","error", "-f","lavfi", "-i","color=blue:s=32x24:r=30:d=1",
      "-f","lavfi", "-i","sine=f=660:r=48000:d=1", "-af","volume=4",
      "-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac",resolve(root,"fixture.mp4")]);
    const input = resolve(root,"entry.jsx"), out = resolve(root,"out.mp4");
    await Bun.write(input,`import {Composition, Html5Video, Loop, OffthreadVideo, Sequence, registerRoot, staticFile} from "remotion";
      const Scene = ({behavior,outer}) => <Sequence from={2}>{outer
        ? <Loop durationInFrames={6} times={3}><Sequence from={1} layout="none"><OffthreadVideo
            src={staticFile("fixture.mp4")} trimBefore={1} volume={frame => frame < 6 ? 1 : 0}
            loopVolumeCurveBehavior={behavior} /></Sequence></Loop>
        : <Html5Video src={staticFile("fixture.mp4")} loop trimBefore={1} durationInFrames={6}
            volume={frame => frame < 6 ? 1 : 0} loopVolumeCurveBehavior={behavior} />}</Sequence>;
      registerRoot(() => <Composition id="Clip" component={Scene} width={32} height={24} fps={30} durationInFrames={20} defaultProps={{behavior:"repeat"}} />);`);
    const peak = (pcm: DataView, frame: number) => {
      let p = 0;
      for (let i=frame*1600+400; i<frame*1600+1200; i++) p = Math.max(p, Math.abs(pcm.getFloat32(i*4,true)));
      return p;
    };
    for (const [outer, behavior] of [[false,"repeat"], [false,"extend"], [true,"repeat"], [true,"extend"]] as const) {
      const res = await render({input,out,renderer:"cpu",remotionEntry:true,publicDir:root,inputProps:{behavior,outer}});
      expect(res.probe.streams[1].codec_name).toBe("aac");
      const pcm = await command([ffmpeg,"-v","error","-i",out,"-map","0:a:0","-ac","1","-ar","48000","-f","f32le","pipe:1"]);
      const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      expect(peak(samples, 4)).toBeGreaterThan(0.16);
      if (behavior === "repeat") expect(peak(samples, 12)).toBeGreaterThan(0.16);
      else expect(peak(samples, 12)).toBeLessThan(0.01);
      if (outer) expect(peak(samples, 8)).toBeLessThan(0.01);
    }
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}, 40_000);

integration("natural-end VFR loops share the video clock with a shorter audio track at 1× and 1.5×", async () => {
  const root = resolve(`artifacts/media-natural-loop-${process.pid}-${Date.now()}`);
  await mkdir(root, { recursive: true });
  const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
  try {
    const sample = resolve(root, "色と短い音.mov");
    const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
    const raw = new Uint8Array(32 * 24 * 4 * colors.length);
    colors.forEach((rgb, frame) => {
      for (let p = 0; p < 32 * 24; p++) raw.set([...rgb, 255], (frame * 32 * 24 + p) * 4);
    });
    await command([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "32x24", "-framerate", "5", "-i", "pipe:0",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.19",
      "-vf", "settb=1/1000,setpts=if(eq(N\\,0)\\,0\\,if(eq(N\\,1)\\,37\\,if(eq(N\\,2)\\,96\\,270)))",
      "-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-video_track_timescale", "1000", "-c:v", "libx264rgb",
      "-crf", "0", "-bf", "0", "-bsf:v", "setts=duration=if(eq(N\\,3)\\,200\\,DURATION)", "-c:a", "pcm_s16le", sample], raw);
    const clock = JSON.parse(new TextDecoder().decode(await command([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=best_effort_timestamp,duration,pkt_duration:stream=time_base", "-show_streams", "-of", "json", sample])));
    const pts = clock.frames.map((frame: { best_effort_timestamp: number }) => Number(frame.best_effort_timestamp));
    expect(clock.streams[0].time_base).toBe("1/1000");
    expect(pts).toEqual([0, 37, 96, 270]);
    const last = clock.frames.at(-1);
    const end = pts.at(-1)! + Number(last.duration ?? last.pkt_duration);
    expect(end).toBe(470);

    const entry = resolve(root, "entry.tsx");
    await Bun.write(entry, `import {AbsoluteFill, Composition, Html5Video, Sequence, registerRoot, staticFile} from "remotion";
      const src = staticFile("色と短い音.mov");
      function Scene({rate}) {
        return <AbsoluteFill style={{backgroundColor:"black"}}><Sequence from={2}>
          <Html5Video src={src} loop trimBefore={1} playbackRate={rate}
            loopVolumeCurveBehavior="extend" volume={(frame) => frame >= 0 ? 1 : 0} />
        </Sequence></AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Clip" component={Scene} width={32} height={24} fps={30} durationInFrames={76}
        defaultProps={{rate:1}} />);`);
    const framesBytes = 32 * 24 * 4;
    for (const [num, den] of [[1, 1], [3, 2]] as const) {
      const rate = num / den;
      const out = resolve(root, `loop-${num}.mp4`);
      const rawFrames = resolve(root, `loop-${num}.rgba`);
      const result = await render({ input: entry, out, rawFrames, renderer: "cpu", remotionEntry: true, composition: "Clip",
        publicDir: root, inputProps: { rate } });
      expect(result.probe.streams).toContainEqual(expect.objectContaining({ codec_name: "aac" }));
      expect(result.media.sources).toBe(1);
      const rgba = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
      expect(rgba.length).toBe(76 * framesBytes);
      for (let f = 0; f < 76; f++) {
        // Compare only integer ticks on the source time base; expected natural
        // end is neither the last frame's start nor the shorter audio's end.
        const offset = f * framesBytes + (7 * 32 + 9) * 4;
        const position = 1000 * den + ((f - 2) * 1000 * num) % (end * 30 * den - 1000 * den);
        const color = f < 2 ? [0, 0, 0] : colors[pts.findLastIndex((tick: number) => tick * 30 * den <= position)]!;
        expect([...rgba.slice(offset, offset + 3)]).toEqual(color);
      }
      const samples = new Float32Array((await command([ffmpeg, "-v", "error", "-i", out, "-map", "0:a:0",
        "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"])).buffer);
      const peak = (time: number) => samples.slice(Math.floor(48000 * time), Math.floor(48000 * (time + .025)))
        .reduce((p, x) => Math.max(p, Math.abs(x)), 0);
      const period = (end / 1000 - 1 / 30) / rate;
      for (let cycle = 0; cycle < 5; cycle++) {
        const start = 2 / 30 + cycle * period;
        expect(peak(start + .05 / rate)).toBeGreaterThan(.055);
        expect(peak(start + .30 / rate)).toBeLessThan(.015);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
