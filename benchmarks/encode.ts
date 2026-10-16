import "./lock";
import { render } from "../packages/rendrix/src/render";
import { mkdir } from "node:fs/promises";
await mkdir("artifacts/encoding",{recursive:true});
await render({input:"examples/intro.tsx",out:"artifacts/encoding/source.mp4",renderer:"cpu",rawFrames:"artifacts/encoding/frames.rgba"});
const ms:number[]=[];
let warmup_ms = 0;
const probes: unknown[] = [];
for(let run=-1;run<3;run++) {
  const out = `artifacts/encoding/${run < 0 ? "warmup" : run}.mp4`;
  const start=performance.now();
  const encoder=Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg","-hide_banner","-loglevel","error","-y","-f","rawvideo","-pixel_format","rgba","-video_size","1280x720","-framerate","30","-i","artifacts/encoding/frames.rgba","-an","-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-threads","2","-movflags","+faststart",out],{stdout:"ignore",stderr:"inherit"});
  if(await encoder.exited!==0) throw new Error("Encoding failed");
  const elapsed = performance.now()-start;
  if (run < 0) warmup_ms = elapsed; else ms.push(elapsed);
  const probe = Bun.spawn([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration", "-of", "json", out], { stdout: "pipe", stderr: "inherit" });
  const metadata = JSON.parse(await new Response(probe.stdout).text());
  const stream = metadata.streams[0];
  if (await probe.exited !== 0 || stream.codec_name !== "h264" || stream.width !== 1280 || stream.height !== 720 || stream.nb_read_frames !== "150" || stream.r_frame_rate !== "30/1" || stream.duration !== "5.000000") throw new Error("Invalid encoding output");
  probes.push({run,out,metadata});
}
const result={warmup_ms,encoding_only_ms:ms,probes,includes:"FFmpeg startup, cached raw-file read, RGBA->yuv420p, H264 encoding, MP4 muxing; excludes rendering and final ffprobe"};
await Bun.write("artifacts/encoding/results.json",JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
