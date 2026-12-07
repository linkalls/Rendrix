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
    await expect(probeLocalVideoMetadata(rotation, dir)).rejects.toThrow("rotated");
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
    expect((await checkCompatibility(input)).issues).toEqual([]);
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
