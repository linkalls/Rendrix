import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
export {};
const [input,repeat]=Bun.argv.slice(2);
if(!input)throw new Error("Usage: bun benchmarks/validate-showcase.ts FILE.mp4 [REPEAT.mp4]");
const root=resolve(process.env.RENDRIX_SHOWCASE_VALIDATION_DIR??"artifacts/production-showcase/validation");await mkdir(root,{recursive:true});
const ffmpeg=process.env.RENDRIX_FFMPEG??"ffmpeg";
async function run(tool:string,args:string[]) {
  const child=Bun.spawn([tool,...args],{stdout:"pipe",stderr:"pipe"});
  const out=new Response(child.stdout).arrayBuffer(),error=new Response(child.stderr).text();
  if(await child.exited!==0)throw new Error(await error);await error;return await out;
}
function check(value:unknown,message:string):asserts value{if(!value)throw new Error(message);}
const probe=JSON.parse(new TextDecoder().decode(await run(process.env.RENDRIX_FFPROBE??"ffprobe",["-v","error","-show_streams","-show_frames","-show_entries","stream=codec_type,codec_name,width,height,r_frame_rate,duration,sample_rate,channels:frame=media_type,best_effort_timestamp_time,width,height","-of","json",input])));
const video=probe.streams.find((s:any)=>s.codec_type==="video"),audio=probe.streams.find((s:any)=>s.codec_type==="audio");
check(video?.codec_name==="h264"&&video.width===1080&&video.height===1920&&video.r_frame_rate==="30/1","Video format mismatch");
check(audio?.codec_name==="aac"&&audio.sample_rate==="48000"&&audio.channels===2,"Audio format mismatch");
check(Math.abs(Number(video.duration)-30)<0.001&&Math.abs(Number(audio.duration)-30)<=1/30,"A/V duration mismatch");
const frames=probe.frames.filter((f:any)=>f.media_type==="video");check(frames.length===900,"Missing decoded frames");
frames.forEach((frame:any,i:number)=>check(frame.width===1080&&frame.height===1920&&Math.abs(Number(frame.best_effort_timestamp_time)-i/30)<0.00001,`PTS/order mismatch ${i}`));
const codes=new Uint8Array(await run(ffmpeg,["-v","error","-i",input,"-vf","crop=280:24:64:1860,format=gray","-an","-f","rawvideo","-"]));
check(codes.length===900*280*24,"Barcode decoded frame count mismatch");
for(let frame=0;frame<900;frame++){
  let code=0;
  for(let bit=0;bit<10;bit++)if(codes[frame*280*24+12*280+bit*28+12]>128)code|=1<<bit;
  check(code===frame,`Missing/duplicate/wrong composition frame: expected ${frame}, got ${code}`);
}
const samples=new Float32Array(await run(ffmpeg,["-v","error","-i",input,"-map","0:a:0","-ac","1","-ar","48000","-f","f32le","-"]));
const rms=(time:number)=>{const values=samples.subarray(Math.round(time*48000),Math.round((time+0.01)*48000));return Math.sqrt(values.reduce((sum,x)=>sum+x*x,0)/values.length);};
const onset=Array.from({length:9},(_,i)=>29.46+i*0.01).find(time=>rms(time)>0.02);
check(onset!==undefined&&Math.abs(onset-29.5)<=1/30,"End-of-export synchronization marker failed");
function amplitude(frequency:number,time:number){let sin=0,cos=0;const count=4800;for(let n=0;n<count;n++){const v=samples[Math.round(time*48000)+n];sin+=v*Math.sin(2*Math.PI*frequency*n/48000);cos+=v*Math.cos(2*Math.PI*frequency*n/48000);}return 2*Math.hypot(sin,cos)/count;}
check(amplitude(880,6)>0.001&&amplitude(880,1)<0.001,"Source clip audio placement failed");
check(amplitude(750,3.5)>0.005,"Separate voice fixture missing");
const hashes=[];
for(const path of repeat?[input,repeat]:[input])hashes.push(new TextDecoder().decode(await run(ffmpeg,["-v","error","-i",path,"-map","0:v:0","-map","0:a:0","-f","framemd5","-"])));
if(repeat)check(hashes[0]===hashes[1],"Repeated CPU decoded A/V stream mismatch");
const sampled=[0,75,120,405,600,825,899];
await run(ffmpeg,["-v","error","-y","-i",input,"-vf",`select='${sampled.map(n=>`eq(n,${n})`).join("+")}'`,"-fps_mode","vfr",`${root}/frame-%02d.png`]);
const result={input,repeat:repeat??null,date:new Date().toISOString(),video,audio,decoded_frames:frames.length,all_pts_valid:true,all_barcode_indices_valid:true,audio_marker_expected:29.5,audio_marker_observed:onset,sync_tolerance:1/30,
  repeated_decoded_av_identical:repeat?hashes[0]===hashes[1]:null,sampled_frames:sampled,
  decoded_av_framemd5_sha256:new Bun.CryptoHasher("sha256").update(hashes[0]).digest("hex"),
  limitations:"Japanese readability and clip/image placement additionally require sampled image review; synthetic vowel voice is not spoken narration. Not a blanket compatibility assessment."};
await Bun.write(`${root}/results.json`,JSON.stringify(result,null,2));
console.log(result);
