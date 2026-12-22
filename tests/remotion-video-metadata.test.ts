import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { probeLocalVideoMetadata } from "../packages/rendrix/src/remotion-video-metadata";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

async function run(args: string[], env = process.env) {
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", env });
  const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (exit) throw new Error(err);
  return out;
}

test("video metadata rejects URLs, pipes and directories before probing", async () => {
  for (const src of ["https://localhost/video.mp4", "pipe:0", "//server/video.mp4"]) {
    await expect(probeLocalVideoMetadata(src, tmpdir())).rejects.toThrow("local");
  }
  await expect(probeLocalVideoMetadata(tmpdir(), tmpdir())).rejects.toThrow("ordinary video file");
});

const ffmpeg = process.env.RENDRIX_FFMPEG ?? Bun.which("ffmpeg");
const ffprobe = process.env.RENDRIX_FFPROBE ?? Bun.which("ffprobe");
if (ffmpeg && ffprobe) test("scoped video metadata controls native export and keeps container audio tail", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-metadata-"));
  try {
    const assets = join(dir, "public");
    await mkdir(assets);
    const file = join(assets, "素材 01.mp4");
    // Four video frames, eight frames worth of audio. The media element's
    // duration is the container playback length, not just the video stream.
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x48:r=20:d=0.2",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
    const expected = { width: 64, height: 48, durationInSeconds: 0.4, aspectRatio: 4 / 3 };
    expect(await probeLocalVideoMetadata(file, dir)).toEqual(expected);
    const webm = join(assets, "clip.webm");
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=blue:s=80x56:r=20:d=0.3",
      "-c:v", "libvpx-vp9", "-threads", "1", webm]);
    expect(await probeLocalVideoMetadata(webm, dir)).toEqual({
      width: 80, height: 56, durationInSeconds: 0.3, aspectRatio: 80 / 56,
    });
    const rotation = join(dir, "rotated.mp4");
    const ffmpegHelp = await run([ffmpeg, "-hide_banner", "-h", "full"]);
    const rotationArgs = ffmpegHelp.includes("-display_rotation")
      ? ["-display_rotation:v:0", "90", "-i", file, "-c", "copy"]
      : ["-i", file, "-c", "copy", "-metadata:s:v:0", "rotate=90"];
    await run([ffmpeg, "-v", "error", ...rotationArgs, rotation]);
    expect(await probeLocalVideoMetadata(rotation, dir)).toEqual({
      width: 48, height: 64, durationInSeconds: 0.4, aspectRatio: 3 / 4,
    });
    const invalid = join(dir, "invalid.mp4");
    await writeFile(invalid, "not a video");
    await expect(probeLocalVideoMetadata(invalid, dir)).rejects.toThrow("could not probe");
    const input = join(dir, "scene.jsx");
    const map = join(dir, "map.json");
    await writeFile(map, JSON.stringify({ "https://example.invalid/movie": file }));
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile } from "remotion";
import { getVideoMetadata } from "@remotion/media-utils";
registerRoot(() => <Composition id="VideoSized" component={() => <AbsoluteFill style={{backgroundColor:"red"}}/>}
  width={32} height={32} fps={20} durationInFrames={1}
  calculateMetadata={async () => {
    const source = staticFile("素材 01.mp4");
    const [local, mapped] = await Promise.all([getVideoMetadata(source), getVideoMetadata("https://example.invalid/movie")]);
    if (local.isRemote || !mapped.isRemote || local.aspectRatio !== 4 / 3) throw new Error("unexpected metadata flags");
    local.width = 999;
    const {width, height, durationInSeconds} = await getVideoMetadata(source);
    return {width, height, durationInFrames: Math.round(durationInSeconds * 20)};
  }} />);`);
    expect((await checkCompatibility(input, { assetMapPath: map })).issues).toEqual([]);
    const env = { ...process.env, RENDRIX_ASSET_MAP: map };
    expect(JSON.parse(await run([process.execPath, cli, "compositions", input, "--remotion-entry"], env))).toEqual([
      { id: "VideoSized", folder: [], width: 64, height: 48, fps: 20, durationInFrames: 8 },
    ]);
    await expect(run([process.execPath, cli, "compositions", input, "--remotion-entry"],
      { ...env, RENDRIX_ASSET_MAP: "" })).rejects.toThrow("requires a local mapping");
    if (process.env.RENDRIX_ENGINE) {
      const out = join(dir, "result.mp4");
      await run([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
        "--composition", "VideoSized", "--out", out], env);
      expect(JSON.parse(await run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,nb_frames,duration", "-of", "json", out])).streams).toEqual([
        { width: 64, height: 48, nb_frames: "8", duration: "0.400000" },
      ]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

if (ffmpeg && ffprobe) test("transport stream metadata uses picture span, not mux time or audio tail", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-ts-metadata-"));
  try {
    const name = "素材 #1.ts";
    const source = join(dir, name);
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=0.5",
      "-f", "lavfi", "-i", "sine=440:sample_rate=48000:d=0.85", "-vf", "setsar=2/1",
      "-c:v", "libx264", "-bf", "2", "-threads", "1", "-c:a", "aac", "-f", "mpegts", source]);
    const {format} = JSON.parse(await run([ffprobe, "-v", "error",
      "-show_entries", "format=start_time,duration,format_name", "-of", "json", source]));
    expect(format.format_name).toBe("mpegts");
    expect(Number(format.start_time)).toBeGreaterThan(1);
    expect(Number(format.duration)).toBeGreaterThan(0.5);
    expect(await probeLocalVideoMetadata(source, dir)).toEqual({
      width: 192, height: 64, aspectRatio: 3, durationInSeconds: 0.5,
    });
    const radio = join(dir, "audio-only.ts");
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=440:sample_rate=48000:d=2",
      "-c:a", "aac", "-f", "mpegts", radio]);
    await expect(probeLocalVideoMetadata(radio, dir)).rejects.toThrow("no video track");
    const entry = join(dir, "transport.jsx");
    await writeFile(entry, `
import React from "react";
import { Composition, OffthreadVideo, registerRoot, staticFile } from "remotion";
import { getVideoMetadata } from "@remotion/media-utils";
const file = staticFile(${JSON.stringify(name)});
registerRoot(() => <Composition id="Transport" width={16} height={16} fps={20} durationInFrames={1}
    component={() => <OffthreadVideo muted src={file} style={{width:"100%",height:"100%",objectFit:"contain"}}/>}
    calculateMetadata={async () => {
      const {width, height, durationInSeconds} = await getVideoMetadata(file);
      return {width, height, durationInFrames: Math.round(durationInSeconds * 20)};
    }}/>);
`);
    const flags = ["--remotion-entry", "--public-dir", dir];
    expect(JSON.parse(await run([process.execPath, cli, "compositions", entry, ...flags]))).toEqual([
      {id: "Transport", folder: [], width: 192, height: 64, fps: 20, durationInFrames: 10},
    ]);
    if (process.env.RENDRIX_ENGINE) {
      const out = join(dir, "result.mp4"), raw = join(dir, "result.rgba");
      await run([process.execPath, cli, "render", entry, "Transport", out, ...flags,
        "--renderer", "cpu", "--raw-frames", raw]);
      expect(JSON.parse(await run([ffprobe, "-v", "error", "-show_entries",
        "stream=width,height,nb_frames,duration", "-of", "json", out])).streams).toEqual([
        {width: 192, height: 64, nb_frames: "10", duration: "0.500000"},
      ]);
      const reference = Bun.spawnSync([ffmpeg, "-v", "error", "-threads", "1", "-i", source,
        "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf", "scale=192:ih:flags=bicubic,setsar=1",
        "-fps_mode", "passthrough", "-threads", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"]);
      if (!reference.success) throw new Error(reference.stderr.toString());
      const result = Buffer.from(await Bun.file(raw).arrayBuffer());
      expect(result.byteLength).toBe(192 * 64 * 4 * 10);
      expect(result.equals(reference.stdout)).toBe(true);
      console.log("Transport stream metadata/export: 10 exact RGBA frames, 192×64, video span 0.5 s");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

if (ffmpeg && ffprobe) test("canonical MP4 display rotations control portrait sizing and native frame orientation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-rotated-source-"));
  try {
    const file = join(dir, "base.mp4");
    const help = await run([ffmpeg, "-hide_banner", "-h", "full"]);
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x48:r=10:d=0.3",
      "-vf", "drawbox=x=32:y=0:w=32:h=48:color=blue:t=fill", "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
    const rotate = (angle: number, out: string) => run([ffmpeg, "-v", "error",
      ...(help.includes("-display_rotation") ? ["-display_rotation:v:0", String(angle), "-i", file, "-c", "copy"]
        : ["-i", file, "-c", "copy", "-metadata:s:v:0", "rotate=" + angle]), out]);
    const input = join(dir, "entry.jsx");
    await writeFile(input, `
import React from "react";
import { Composition, OffthreadVideo, registerRoot, staticFile } from "remotion";
import { getVideoMetadata } from "@remotion/media-utils";
function Scene({file}) {
  return <OffthreadVideo muted src={staticFile(file)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />;
}
registerRoot(() => (
  <Composition id="Rotated" component={Scene} width={32} height={32} fps={10} durationInFrames={1}
    defaultProps={{file: "base.mp4"}} calculateMetadata={async ({props}) => {
      const {width, height, durationInSeconds} = await getVideoMetadata(staticFile(props.file));
      return {width, height, durationInFrames: Math.round(10 * durationInSeconds)};
    }} />
));`);
    for (const [angle, width, height, horizontal] of [[90, 48, 64, false], [-90, 48, 64, false], [180, 64, 48, true]] as const) {
      const name = "rotated" + angle + ".mp4";
      const rotated = join(dir, name);
      await rotate(angle, rotated);
      expect(await probeLocalVideoMetadata(rotated, dir)).toMatchObject({ width, height, aspectRatio: width / height });
      if (process.env.RENDRIX_ENGINE) {
        const out = join(dir, "output-" + angle + ".mp4"), raw = join(dir, "output-" + angle + ".rgba");
        await run([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
          "--public-dir", dir, "--props", JSON.stringify({file: name}), "--out", out, "--raw-frames", raw]);
        expect(JSON.parse(await run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
          "stream=width,height,nb_frames,duration", "-of", "json", out])).streams).toEqual([
          {width, height, nb_frames: "3", duration: "0.300000"},
        ]);
        const ref = Bun.spawnSync([ffmpeg, "-v", "error", "-i", rotated, "-frames:v", "1", "-pix_fmt", "rgba",
          "-threads", "1", "-f", "rawvideo", "pipe:1"]);
        if (ref.exitCode !== 0) throw new Error(ref.stderr.toString());
        const native = new Uint8Array(await Bun.file(raw).arrayBuffer());
        const pixel = (bytes: Uint8Array, frac: number) => {
          const x = Math.floor(width * (horizontal ? frac : 0.5));
          const y = Math.floor(height * (horizontal ? 0.5 : frac));
          const at = 4 * (y * width + x);
          return [...bytes.subarray(at, at + 4)];
        };
        expect(pixel(native, 0.25)).toEqual(pixel(ref.stdout, 0.25));
        expect(pixel(native, 0.75)).toEqual(pixel(ref.stdout, 0.75));
        expect(pixel(native, 0.25)).not.toEqual(pixel(native, 0.75));
      }
    }
    if (help.includes("-display_rotation")) {
      const oblique = join(dir, "oblique.mp4");
      await rotate(45, oblique);
      await expect(probeLocalVideoMetadata(oblique, dir)).rejects.toThrow("display matrix");
      if (process.env.RENDRIX_ENGINE) {
        // Without calculateMetadata, the native decoder still independently rejects it.
        const broken = join(dir, "oblique.jsx");
        await writeFile(broken, `import React from "react";
import { Composition, OffthreadVideo, registerRoot, staticFile } from "remotion";
registerRoot(() => <Composition id="Oblique" component={() => <OffthreadVideo muted src={staticFile("oblique.mp4")} />}
  width={64} height={48} fps={10} durationInFrames={1} />);`);
        await expect(run([process.execPath, cli, "render", broken, "--remotion-entry", "--renderer", "cpu",
          "--public-dir", dir, "--out", join(dir, "bad.mp4")])).rejects.toThrow("Unsupported video display matrix");
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

if (ffmpeg && ffprobe) test("four reflected MP4 display matrices preserve displayed quadrants and duration", async () => {
  const binary = ffmpeg;
  const probe = ffprobe;
  const options = await run([binary, "-hide_banner", "-h", "full"]);
  // FFmpeg older than 6 cannot write these display-matrix test fixtures.
  if (!options.includes("-display_hflip") || !options.includes("-display_vflip")) return;
  const dir = await mkdtemp(join(tmpdir(), "rendrix-reflected-source-"));
  try {
    const base = join(dir, "base.mp4");
    await run([binary, "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x48:r=10:d=0.3",
      "-vf", "drawbox=x=32:y=0:w=32:h=24:color=blue:t=fill,drawbox=x=0:y=24:w=32:h=24:color=green:t=fill,drawbox=x=32:y=24:w=32:h=24:color=white:t=fill",
      "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", base]);
    const entry = join(dir, "entry.jsx");
    await writeFile(entry, `
import React from "react";
import {Composition, OffthreadVideo, registerRoot, staticFile} from "remotion";
import {getVideoMetadata} from "@remotion/media-utils";
registerRoot(() => <Composition id="Reflected" width={16} height={16} fps={10} durationInFrames={1}
  defaultProps={{file:"base.mp4"}}
  calculateMetadata={async ({props}) => {
    const {width,height,durationInSeconds} = await getVideoMetadata(staticFile(props.file));
    return {width,height,durationInFrames: Math.round(durationInSeconds*10)};
  }}
  component={({file}) => <OffthreadVideo muted src={staticFile(file)} style={{width:"100%",height:"100%"}}/>}/>);
`);
    for (const [angle, axis, width, height] of [
      [0, "h", 64, 48], [0, "v", 64, 48], [90, "h", 48, 64], [90, "v", 48, 64],
    ] as const) {
      const name = `reflected-${angle}-${axis}.mp4`;
      const source = join(dir, name);
      await run([binary, "-v", "error", "-display_rotation:v:0", String(angle), `-display_${axis}flip:v:0`,
        "-i", base, "-map", "0:v:0", "-c:v", "copy", source]);
      expect(await probeLocalVideoMetadata(source, dir)).toEqual({ width, height, aspectRatio: width / height, durationInSeconds: 0.3 });
      if (!process.env.RENDRIX_ENGINE) continue;
      const out = join(dir, name + ".out.mp4"), raw = join(dir, name + ".rgba");
      await run([process.execPath, cli, "render", entry, "--remotion-entry", "--renderer", "cpu",
        "--public-dir", dir, "--props", JSON.stringify({file: name}), "--out", out, "--raw-frames", raw]);
      expect(JSON.parse(await run([probe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,nb_frames,duration", "-of", "json", out])).streams).toEqual([
        {width, height, nb_frames: "3", duration: "0.300000"},
      ]);
      const ref = Bun.spawnSync([binary, "-v", "error", "-i", source, "-frames:v", "1", "-pix_fmt", "rgba",
        "-threads", "1", "-f", "rawvideo", "pipe:1"]);
      if (!ref.success) throw new Error(ref.stderr.toString());
      const rgba = new Uint8Array(await Bun.file(raw).arrayBuffer());
      expect(rgba.byteLength).toBe(width * height * 4 * 3);
      const samples = [];
      for (const y of [height / 4, height * 3 / 4]) for (const x of [width / 4, width * 3 / 4]) {
        const offset = (y * width + x) * 4;
        expect([...rgba.subarray(offset, offset + 4)]).toEqual([...ref.stdout.subarray(offset, offset + 4)]);
        samples.push(rgba.subarray(offset, offset + 4).join(","));
      }
      expect(new Set(samples).size).toBe(4);
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 45_000);

if (ffmpeg && ffprobe) test("video display corrects non-square pixels before rotation without changing the frame clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-pixel-aspect-"));
  try {
    const source = join(dir, "wide.mp4"), portrait = join(dir, "portrait.mp4"), fractional = join(dir, "fractional.mp4");
    const make = (ratio: string, out: string) => run([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
      "color=c=red:s=64x48:r=10:d=0.3", "-vf", "drawbox=x=32:y=0:w=32:h=48:color=blue:t=fill,setsar=" + ratio,
      "-c:v", "libx264", "-threads", "1", "-crf", "0", "-pix_fmt", "yuv420p", out]);
    await make("2/1", source);
    await make("4/3", fractional);
    const help = await run([ffmpeg, "-hide_banner", "-h", "full"]);
    await run([ffmpeg, "-v", "error", ...(help.includes("-display_rotation")
      ? ["-display_rotation:v:0", "90", "-i", source, "-c", "copy"]
      : ["-i", source, "-c", "copy", "-metadata:s:v:0", "rotate=90"]), portrait]);
    const input = join(dir, "entry.jsx");
    await writeFile(input, `
      import {Composition, OffthreadVideo, registerRoot, staticFile} from "remotion";
      import {getVideoMetadata} from "@remotion/media-utils";
      registerRoot(() => <Composition id="Display" component={({file}) =>
        <OffthreadVideo muted src={staticFile(file)} style={{width:"100%",height:"100%",objectFit:"contain"}}/>}
        width={64} height={64} fps={10} durationInFrames={1} defaultProps={{file:"wide.mp4"}}
        calculateMetadata={async ({props}) => {
          const {width,height,durationInSeconds} = await getVideoMetadata(staticFile(props.file));
          return {width, height, durationInFrames:Math.round(durationInSeconds*10)};
        }}/>);`);
    for (const [file, width, height, vertical] of [
      [source, 128, 48, false], [portrait, 48, 128, true], [fractional, 85, 48, false],
    ] as const) {
      expect(await probeLocalVideoMetadata(file, dir)).toEqual({
        width, height, durationInSeconds:0.3, aspectRatio:width/height,
      });
      if (!process.env.RENDRIX_ENGINE) continue;
      const out = file + "-out.mp4", raw = file + ".rgba";
      await run([process.execPath, cli, "render", input, "Display", out, "--public-dir", dir, "--remotion-entry",
        "--renderer", "cpu", "--pixel-format", width % 2 ? "yuv444p" : "yuv420p",
        "--props", JSON.stringify({file:file.slice(dir.length+1)}), "--raw-frames", raw]);
      const stream = JSON.parse(await run([ffprobe,"-v","error","-select_streams","v:0","-show_entries",
        "stream=width,height,sample_aspect_ratio,nb_frames,duration","-of","json",out])).streams[0];
      expect(stream).toMatchObject({ width,height,nb_frames:"3",duration:"0.300000" });
      expect(["1:1","N/A",undefined]).toContain(stream.sample_aspect_ratio);
      if (vertical) {
        // A cold seek starts at a nonzero source ordinal. Prefix discard
        // must precede both the anamorphic resize and the 90-degree rotation.
        const one = file + "-late.rgba";
        const diagnostic = JSON.parse(await run([process.execPath, cli, "render", input, "Display",
          file + "-late.mp4", "--public-dir", dir, "--remotion-entry", "--renderer", "cpu",
          "--props", JSON.stringify({file:file.slice(dir.length+1)}), "--frames", "2-2", "--raw-frames", one]));
        expect(diagnostic.media).toMatchObject({decoder_starts:1,decoded_frames:3,
          preroll_rgba_frames_avoided:process.env.RENDRIX_VIDEO_PREROLL === "0" ? 0 : 2});
        const bytes = await Bun.file(raw).bytes();
        expect(await Bun.file(one).bytes()).toEqual(bytes.subarray(2*width*height*4));
      }
      const encoded = Bun.spawnSync([ffmpeg,"-v","error","-i",out,"-an","-pix_fmt","rgba",
        "-threads","1","-f","rawvideo","pipe:1"], { stdout:"pipe", stderr:"pipe" });
      if (!encoded.success) throw new Error(encoded.stderr.toString());
      for (const bytes of [await Bun.file(raw).bytes(), encoded.stdout]) {
        expect(bytes.byteLength).toBe(width*height*4*3);
        for (let frame = 0; frame < 3; frame++) {
          const dominant = (fraction: number, edge: number) => {
            const x = vertical ? edge : Math.floor(width*fraction);
            const y = vertical ? Math.floor(height*fraction) : edge;
            const at = ((frame*height+y)*width+x)*4;
            const [r,,b] = bytes.subarray(at,at+3);
            expect(Math.max(r!,b!)).toBeGreaterThan(225);
            expect(Math.min(r!,b!)).toBeLessThan(25);
            return r! > b! ? "red" : "blue";
          };
          // Check near both far edges too: an incorrect intrinsic aspect
          // ratio would letterbox the pixels in objectFit:"contain".
          for (const edge of [3,(vertical ? width : height)-4]) {
            expect([dominant(0.15,edge),dominant(0.85,edge)].sort()).toEqual(["blue","red"]);
          }
        }
      }
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 45_000);
