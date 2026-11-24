import assert from "node:assert/strict";
import {mkdir, mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {render, renderStill} from "../../packages/rendrix/src/render.ts";
import {cueFrames, fps, sampleRate, videoFrames, verifyPcm} from "./verify-pcm.mjs";
import {verifyVisualMarkers} from "./verify-video.mjs";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";

function toneWav(durationSamples, channel, frequency, amplitude, active = () => true) {
  const out = Buffer.alloc(44 + durationSamples * 4);
  out.write("RIFF", 0);
  out.writeUInt32LE(out.length - 8, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(durationSamples * 4, 40);
  for (let i = 0; i < durationSamples; i++) {
    if (!active(i)) continue;
    const value = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * frequency * i) / sampleRate));
    out.writeInt16LE(value, 44 + i * 4 + channel * 2);
  }
  return out;
}

async function checked(cmd) {
  const proc = Bun.spawn(cmd, {stdout:"pipe", stderr:"pipe"});
  const [stdout, stderr, exit] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited,
  ]);
  if (exit !== 0) throw new Error(`${cmd[0]} exited ${exit}: ${stderr}`);
  return new Uint8Array(stdout);
}

const dir = await mkdtemp(join(tmpdir(), "rendrix-同期-"));
try {
  const bed = join(dir, "背景.wav"), pulse = join(dir, "合図.wav"), out = join(dir, "日本語字幕.mp4");
  await Bun.write(bed, toneWav(videoFrames * sampleRate / fps, 0, 330, 0.08));
  // The public mixer supports two tracks. Put all distinct cues in a single
  // source stem, while the continuous background stays on a separate track.
  const cueStarts = cueFrames.map(f => Math.round(f * sampleRate / fps));
  await Bun.write(pulse, toneWav(videoFrames * sampleRate / fps, 1, 940, 0.65,
    sample => cueStarts.some(n => sample >= n && sample < n + sampleRate / 10)));
  const input = fileURLToPath(new URL("./jp-sync-fixture.tsx", import.meta.url));
  await render({input, out, renderer:"cpu", encoder:"libx264", audioTracks:[
    {path:bed, startFrame:0, durationFrames:videoFrames},
    {path:pulse, startFrame:0, durationFrames:videoFrames},
  ]});
  const metadata = JSON.parse(new TextDecoder().decode(await checked([
    ffprobe,"-v","error","-count_frames","-show_streams","-of","json",out,
  ])));
  const video = metadata.streams.find((s)=>s.codec_type==="video");
  const audio = metadata.streams.find((s)=>s.codec_type==="audio");
  assert.equal(metadata.streams.length,2);
  assert.equal(video.codec_name,"h264");
  assert.equal(video.avg_frame_rate,"29/1");
  assert.equal(video.nb_read_frames,String(videoFrames));
  assert.equal(video.width,640);
  assert.equal(video.height,360);
  assert.ok(video.start_time==="0.000000");
  assert.equal(audio.codec_name,"aac");
  assert.equal(audio.channels,2);
  assert.equal(Number(audio.sample_rate),sampleRate);
  const rgb = await checked([
    ffmpeg,"-nostdin","-v","error","-i",out,"-map","0:v:0","-an",
    "-vf","crop=12:12:12:12,scale=1:1:flags=area,format=rgb24",
    "-fps_mode","passthrough","-threads","1","-f","rawvideo","pipe:1",
  ]);
  const markers = verifyVisualMarkers(rgb);
  const pcm = await checked([
    ffmpeg,"-nostdin","-v","error","-i",out,"-map","0:a:0",
    "-f","f32le","-c:a","pcm_f32le","pipe:1",
  ]);
  const timing = verifyPcm(pcm, Number(audio.start_time));
  console.log(JSON.stringify({platform:process.platform,fps,videoFrames,markers,...timing}));
  const select = cueFrames.map(n=>`eq(n\\,${n})`).join("+");
  const width=450,height=90;
  const caption = await checked([
    ffmpeg,"-nostdin","-v","error","-i",out,"-map","0:v:0","-an",
    "-vf",`select=${select},crop=${width}:${height}:120:130,format=gray`,
    "-fps_mode","passthrough","-threads","1","-f","rawvideo","pipe:1",
  ]);
  const frameBytes=width*height;
  assert.equal(caption.length,3*frameBytes,"Expected three decoded caption crops");
  const regions=Array.from({length:3},(_,i)=>caption.slice(i*frameBytes,(i+1)*frameBytes));
  const masks=regions.map(r=>r.map(p=>Number(p>160)));
  const lit = masks.map(r=>r.reduce((sum,p)=>sum+p,0));
  const changes = masks.slice(1).map((r,i)=>r.reduce((n,p,j)=>n+Number(p!==masks[i][j]),0));
  const captionStats = {cueFrames, lit, changes};
  console.log(JSON.stringify(captionStats));
  if (!(lit.every(n=>n>120&&n<4000)&&changes.every(n=>n>80))) {
    const diagnostic = process.env.RENDRIX_CAPTION_DIAGNOSTICS;
    if(diagnostic) {
      await mkdir(diagnostic,{recursive:true});
      for(const [i,frame] of cueFrames.entries()) {
        const gray = Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`),regions[i]]);
        await Bun.write(join(diagnostic,`encoded-${frame}.pgm`),gray);
        await renderStill({input,out:join(diagnostic,`native-${frame}.png`),frame,renderer:"cpu"});
      }
    }
    assert.fail(`Caption contrast and frame-to-frame change required: ${JSON.stringify(captionStats)}`);
  }
  console.log("PASS: decoded 60-second Japanese caption fixture and audio cues remain synchronized");
} finally {
  await rm(dir,{recursive:true,force:true});
}
