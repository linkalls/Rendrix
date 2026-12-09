import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { frameData, frameHtml, Sequence, VideoClip } from "rendrix";
import { RemotionVideo } from "../packages/rendrix/src/remotion-video";

const config = { width:64, height:48, fps:25, durationInFrames:9 };

function request(html: string) {
  const key = html.match(/rendrix-video:frame\?request=([^"]*)"/)?.[1];
  return key ? JSON.parse(new URLSearchParams("request=" + key).get("request")!) : null;
}

test("native video receives exact fractional frames through Sequence rate, trim, loop and freeze", () => {
  const leaf = h(VideoClip, {src:"clip.mp4",from:1,durationInFrames:12});
  const child = () => h(Sequence, {playbackRate:.3,trimBefore:1},
    h(Sequence, {playbackRate:1.5,loop:true,durationInFrames:3}, leaf));
  expect(request(frameHtml(child,config,1))).toMatchObject({frame:0,frame_fraction:{numerator:19,denominator:20}});
  expect(request(frameHtml(child,config,4))).toBeNull(); // nested loop wrapped to .3, before VideoClip.from.
  const frozen = () => h(Sequence,{playbackRate:.5,freeze:3},leaf);
  expect(request(frameHtml(frozen,config,7))).toMatchObject({frame:2});
  expect(request(frameHtml(frozen,config,7))).not.toHaveProperty("frame_fraction");

  const supported = () => h(Sequence, {playbackRate:.5}, h(RemotionVideo,{src:"clip.mp4",muted:true,playbackRate:2}));
  expect(frameData(supported,config,1).audio).toEqual([]);
  expect(request(frameData(supported,config,1).html)).toMatchObject({frame:0,frame_fraction:{numerator:1,denominator:2},
    speed:{numerator:2,denominator:1}});
  const audible = () => h(Sequence, {playbackRate:.5}, h(RemotionVideo,{src:"clip.mp4"}));
  expect(frameData(audible,config,1).audio[0]).toMatchObject({
    frame:1, duration:18, tempo:{rate:.5}, video_audio:true,
  });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("retimed muted VFR clip picks exact native PTS with nested and media rates", async () => {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-retimed-vfr-"));
  try {
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const colors = [[255,0,0],[0,255,0],[0,0,255],[255,255,0],[255,0,255]];
    const frames = Uint8Array.from(colors.flatMap(rgb => Array.from({length:32*24}, () => [...rgb,255]).flat()));
    const source = join(dir,"vfr clip.mp4"), entry = join(dir,"entry.jsx"), out = join(dir,"retime.mp4"), rgba = join(dir,"native.rgba");
    function run(cmd:string[], stdin?:Uint8Array) {
      const r = Bun.spawnSync(cmd, stdin ? { stdin } : {});
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout;
    }
    run([ffmpeg,"-v","error","-f","rawvideo","-pixel_format","rgba","-video_size","32x24","-framerate","4","-i","pipe:0",
      "-vf","settb=1/1000,setpts='if(eq(N,0),0,if(eq(N,1),20,if(eq(N,2),55,if(eq(N,3),130,250))))'",
      "-fps_mode","passthrough","-enc_time_base","1:1000","-video_track_timescale","1000","-c:v","libx264rgb","-crf","0","-bf","0",source], frames);
    await Bun.write(entry, `
      import { AbsoluteFill, Composition, Sequence, OffthreadVideo, registerRoot, staticFile } from "remotion";
      const src = staticFile("vfr clip.mp4");
      const style = (left) => ({position:"absolute",left,top:0,width:32,height:24});
      function Scene() {
        return <AbsoluteFill style={{background:"black"}}>
          <Sequence from={1} playbackRate={0.5} durationInFrames={6}>
            <OffthreadVideo muted src={src} style={style(0)}/>
          </Sequence>
          <Sequence playbackRate={0.5}>
            <Sequence playbackRate={1.5}>
              <OffthreadVideo muted loop src={src} style={style(32)} playbackRate={2} trimBefore={1} trimAfter={5}/>
            </Sequence>
          </Sequence>
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Vfr" component={Scene} width={64} height={48} fps={25} durationInFrames={9} />);
    `);
    run([process.execPath,"packages/rendrix/src/cli.ts","render",entry,"Vfr",out,"--renderer","cpu",
      "--remotion-entry","--public-dir",dir,"--raw-frames",rgba]);
    const pixels = await readFile(rgba);
    expect(pixels.length).toBe(64*48*4*9);
    const color = (f:number,x:number) => {
      const pos = ((f*48+10)*64+x)*4;
      return [...pixels.subarray(pos,pos+3)];
    };
    expect(Array.from({length:9},(_,f)=>color(f,12))).toEqual([[0,0,0],
      ...[0,1,1,2,2,2,2,3].map(i=>colors[i])]);
    expect(Array.from({length:9},(_,f)=>color(f,44))).toEqual([1,2,3,2,2,3,2,3,1].map(i=>colors[i]));
    const decoded = run([ffmpeg,"-v","error","-i",out,"-pix_fmt","rgb24","-threads","1","-f","rawvideo","-"]);
    expect(decoded.length).toBe(64*48*3*9);
    const sample = ((2*48+10)*64+12)*3;
    expect(decoded[sample+1]!).toBeGreaterThan(220); // exact 20 ms green, not the earlier red frame.
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 60_000);
