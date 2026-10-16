import { render } from "../packages/rendrix/src/render";
import { mkdir } from "node:fs/promises";
await mkdir("artifacts/encoding",{recursive:true});
await render({input:"examples/intro.tsx",out:"artifacts/encoding/source.mp4",renderer:"cpu",rawFrames:"artifacts/encoding/frames.rgba"});
const ms:number[]=[];
for(let run=0;run<3;run++) {
  const start=performance.now();
  const encoder=Bun.spawn(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","rawvideo","-pixel_format","rgba","-video_size","1280x720","-framerate","30","-i","artifacts/encoding/frames.rgba","-an","-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-threads","2","-movflags","+faststart",`artifacts/encoding/${run}.mp4`],{stdout:"ignore",stderr:"inherit"});
  if(await encoder.exited!==0) throw new Error("Encoding failed");
  ms.push(performance.now()-start);
}
const result={encoding_only_ms:ms,includes:"FFmpeg startup, cached raw-file read, RGBA->yuv420p, H264 encoding, MP4 muxing; excludes rendering"};
await Bun.write("artifacts/encoding/results.json",JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
