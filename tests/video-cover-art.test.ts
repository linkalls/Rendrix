import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { probeLocalVideoMetadata } from "../packages/rendrix/src/remotion-video-metadata";
import { withPreviewSession } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

function run(args: string[]) {
  const p = Bun.spawnSync(args, {stdout:"pipe",stderr:"pipe",timeout:20_000});
  if (!p.success) throw new Error(p.stderr.toString());
  return p.stdout;
}

function ordinaryBoxes(bytes: Buffer, start: number, end: number) {
  const boxes: {kind: string; start: number; end: number}[] = [];
  for (let cursor = start; cursor < end;) {
    const length = bytes.readUInt32BE(cursor);
    if (length < 8 || cursor + length > end) throw new Error("Unexpected box in generated MP4 fixture");
    boxes.push({kind:bytes.toString("ascii",cursor+4,cursor+8),start:cursor,end:cursor+length});
    cursor += length;
  }
  return boxes;
}

// FFmpeg normally writes cover metadata after video track metadata. Putting
// it before the tracks tests a demuxer stream index of zero for the cover.
// No sample offsets change: mdat and the size of moov stay where they were.
function moveCoverBeforeTracks(bytes: Buffer) {
  const moov = ordinaryBoxes(bytes,0,bytes.length).find(box=>box.kind==="moov");
  if (!moov) throw new Error("Fixture lacks moov");
  const boxes = ordinaryBoxes(bytes,moov.start+8,moov.end);
  const cover = boxes.find(box=>box.kind==="udta");
  if (!cover) throw new Error("Fixture lacks cover metadata");
  return Buffer.concat([bytes.subarray(0,moov.start+8),bytes.subarray(cover.start,cover.end),
    ...boxes.filter(box=>box!==cover).map(box=>bytes.subarray(box.start,box.end)),bytes.subarray(moov.end)]);
}

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "cover art first: native preview and MP4 use the indexed moving picture, with audio",
  async () => {
    const dir = await mkdtemp(join(tmpdir(),"rendrix-cover-art-"));
    try {
      const jpeg = join(dir,"cover.jpg"), coverLast = join(dir,"original.mp4"), coverFirst = join(dir,"featured.mp4"),
        audioOnly = join(dir,"audio-cover.m4a"), entry = join(dir,"scene.jsx"), out = join(dir,"output.mp4");
      run([ffmpeg,"-v","error","-f","lavfi","-i","color=c=green:s=32x32:r=1","-frames:v","1","-threads","1",
        "-pix_fmt","yuvj420p",jpeg]);
      run([ffmpeg,"-v","error","-filter_complex_threads","1",
        "-f","lavfi","-i","color=c=red:s=96x64:r=10:d=0.2","-f","lavfi","-i","color=c=blue:s=96x64:r=10:d=0.2",
        "-f","lavfi","-i","sine=frequency=880:sample_rate=48000:duration=0.4","-i",jpeg,
        "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0[v]","-map","[v]","-map","2:a:0","-map","3:v:0",
        "-c:v:0","libx264","-threads:v:0","1","-pix_fmt:v:0","yuv420p","-c:a","aac",
        "-c:v:1","copy","-disposition:v:1","attached_pic",coverLast]);
      await Bun.write(coverFirst,moveCoverBeforeTracks(await readFile(coverLast)));
      const inputStreams = JSON.parse(run([ffprobe,"-v","error","-show_entries",
        "stream=index,codec_name,width,height:stream_disposition=attached_pic","-of","json",coverFirst]).toString()).streams;
      expect(inputStreams).toMatchObject([
        { index:0,codec_name:"mjpeg",width:32,height:32,disposition:{attached_pic:1} },
        { index:1,codec_name:"h264",width:96,height:64,disposition:{attached_pic:0} },
        { index:2,codec_name:"aac" },
      ]);
      expect(await probeLocalVideoMetadata(coverFirst,dir)).toMatchObject({width:96,height:64,durationInSeconds:0.4});
      await Bun.write(entry,`
        import {Composition, OffthreadVideo, registerRoot, staticFile} from "remotion";
        registerRoot(()=><Composition id="Clip" component={({file})=><OffthreadVideo src={staticFile(file)}
          style={{width:"100%",height:"100%"}}/>} width={96} height={64} fps={10} durationInFrames={4}
          defaultProps={{file:"featured.mp4"}}/>);
      `);
      const invoke = (command: string, ...rest: string[]) =>
        [process.execPath,cli,command,entry,"Clip","--remotion-entry","--renderer","cpu","--public-dir",dir,...rest];
      const still = join(dir,"still.png");
      run(invoke("still",still,"--frame","3"));
      run(invoke("render",out));
      const stats = JSON.parse(run([ffprobe,"-v","error","-count_frames","-show_entries",
        "stream=codec_name,width,height,nb_read_frames,sample_rate","-of","json",out]).toString()).streams;
      expect(stats).toMatchObject([
        {codec_name:"h264",width:96,height:64,nb_read_frames:"4"}, {codec_name:"aac",sample_rate:"48000"},
      ]);
      const decode = (path: string) =>
        run([ffmpeg,"-v","error","-i",path,"-an","-pix_fmt","rgb24","-threads","1","-f","rawvideo","pipe:1"]);
      const rgb = decode(out), stride = 96*64*3, at = (32*96+48)*3;
      const frameColor = (pixels: Buffer, frame: number) => {
        const [r,g,b] = pixels.subarray(frame*stride+at,frame*stride+at+3);
        expect(g!).toBeLessThan(25);
        expect(Math.max(r!,b!)).toBeGreaterThan(225);
        return r! > b! ? "red" : "blue";
      };
      expect(rgb.length).toBe(4*stride);
      expect([0,1,2,3].map(frame=>frameColor(rgb,frame))).toEqual(["red","red","blue","blue"]);
      expect(frameColor(decode(still),0)).toBe("blue");
      await withPreviewSession({input:entry,composition:"Clip",renderer:"cpu",publicDir:dir,remotionEntry:true},async session=>{
        for (const [frame,color] of [[3,"blue"],[0,"red"]] as const) {
          const preview = join(dir,`preview-${frame}.png`);
          await session.seek({frame,out:preview});
          expect(frameColor(decode(preview),0)).toBe(color);
        }
      });
      const sound = run([ffmpeg,"-v","error","-i",out,"-vn","-f","s16le","pipe:1"]);
      expect(sound.length/4).toBeGreaterThanOrEqual(19_200);
      expect(Array.from({length:240},(_,i)=>Math.abs(sound.readInt16LE((i+2400)*4))).some(n=>n>1000)).toBe(true);

      run([ffmpeg,"-v","error","-f","lavfi","-i","sine=frequency=440:duration=0.4","-i",jpeg,"-map","0:a:0",
        "-map","1:v:0","-c:a","aac","-c:v","copy","-disposition:v:0","attached_pic",audioOnly]);
      await expect(probeLocalVideoMetadata(audioOnly,dir)).rejects.toThrow("no video track");
      expect(()=>run(invoke("still",join(dir,"not-video.png"),"--props",JSON.stringify({file:"audio-cover.m4a"}))))
        .toThrow("attached cover art is not video");
    } finally { await rm(dir,{recursive:true,force:true}); }
  }, 40_000,
);
