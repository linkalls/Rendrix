import {cpus, tmpdir} from "node:os";
import {mkdtemp, rm} from "node:fs/promises";
import {join, resolve} from "node:path";
import {createHash} from "node:crypto";
import {render} from "../packages/rendrix/src/render";

const engine = resolve(process.env.RENDRIX_ENGINE ?? "target/release/rendrix-engine");
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const sourceWidth = 1920, sourceHeight = 1080, fps = 30, sourceFrames = 270;
const width = 640, height = 360, startFrame = 225, endFrame = 237;
const warmup = 2, pairs = 7;
const root = await mkdtemp(join(tmpdir(), "rendrix-preroll-bench-"));
const original = process.env.RENDRIX_VIDEO_PREROLL;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[samples.length >> 1]!;
function ffmpegBytes(args: string[]) {
  const p = Bun.spawnSync([ffmpeg, "-v", "error", ...args], {stdout:"pipe",stderr:"pipe",timeout:45_000});
  if (!p.success) throw Error(p.stderr.toString());
  return p.stdout;
}
try {
  const source = join(root,"moving-source.mp4");
  ffmpegBytes(["-f","lavfi","-i",`testsrc2=s=${sourceWidth}x${sourceHeight}:r=${fps}:d=${sourceFrames/fps}`,
    "-f","lavfi","-i","sine=f=750:r=48000:d=9","-c:v","libx264","-g","60","-bf","2","-preset","veryfast",
    "-pix_fmt","yuv420p","-threads","2","-c:a","aac",source]);
  const entry = join(root,"entry.jsx");
  await Bun.write(entry,`
    import { Composition, OffthreadVideo, registerRoot, staticFile } from "remotion";
    registerRoot(() => <Composition id="Source" width={${width}} height={${height}}
      fps={${fps}} durationInFrames={${sourceFrames}}
      component={() => <OffthreadVideo src={staticFile("moving-source.mp4")} style={{width:"100%",height:"100%"}}/>} />);
  `);
  const rows = {off: [] as number[], on: [] as number[], off_frame_read: [] as number[], on_frame_read: [] as number[]};
  let expected = "";
  for (let pair = 0; pair < warmup + pairs; pair++) {
    for (const mode of pair % 2 === 0 ? ["off","on"] as const : ["on","off"] as const) {
      process.env.RENDRIX_VIDEO_PREROLL = mode === "on" ? "1" : "0";
      const out = join(root,`${mode}.mp4`), rawFrames = join(root,`${mode}.rgba`);
      const start = performance.now();
      const report = await render({input:entry,composition:"Source",out,engine,renderer:"cpu",
        rawFrames,startFrame,endFrame,publicDir:root,remotionEntry:true});
      const elapsed = performance.now()-start;
      if (report.backend !== "cpu" || report.frames !== endFrame-startFrame ||
          report.media.decoder_starts !== 1 || report.media.decoded_frames !== endFrame ||
          report.media.preroll_rgba_frames_avoided !== (mode === "on" ? startFrame : 0) ||
          report.probe.streams?.[0]?.codec_name !== "h264" || report.probe.streams?.[1]?.codec_name !== "aac") {
        throw Error("Unexpected render report: "+JSON.stringify(report));
      }
      const pixels = await Bun.file(rawFrames).bytes();
      const audio = ffmpegBytes(["-i",out,"-map","0:a:0","-f","s16le","pipe:1"]);
      if (pixels.byteLength !== width*height*4*(endFrame-startFrame) || audio.byteLength === 0)
        throw Error("Unexpected raw frame or sample count");
      const verification = [sha(pixels), sha(audio)].join(" ");
      if (expected && expected !== verification) throw Error("Output pixels or sound changed");
      expected = verification;
      if (pair >= warmup) {
        rows[mode].push(elapsed);
        rows[mode === "on" ? "on_frame_read" : "off_frame_read"].push(report.media.timings_ms.frame_read);
      }
    }
  }
  console.log(JSON.stringify({cpu:cpus()[0]?.model,bun:Bun.version,source:{width:sourceWidth,height:sourceHeight,fps,sourceFrames},
    output:{width,height,startFrame,endFrame},warmup,pairs,checksums:expected,
    medians_ms:Object.fromEntries(Object.entries(rows).map(([key,r])=>[key,median(r)])),samples_ms:rows},null,2));
} finally {
  if (original === undefined) delete process.env.RENDRIX_VIDEO_PREROLL;
  else process.env.RENDRIX_VIDEO_PREROLL = original;
  await rm(root,{recursive:true,force:true});
}
