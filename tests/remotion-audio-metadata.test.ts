import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { probeLocalAudioDuration } from "../packages/rendrix/src/remotion-audio-metadata";

const ffprobe = process.env.RENDRIX_FFPROBE || Bun.which("ffprobe");
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

function wav(samples: number) {
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  return b;
}

const entry = `
import React from "react";
import { staticFile, registerRoot, Composition, AbsoluteFill } from "remotion";
import { getAudioDurationInSeconds } from "@remotion/media-utils";
const Scene = () => <AbsoluteFill style={{backgroundColor:"#08a"}}/>;
registerRoot(() => <Composition id="AudioClock" component={Scene} width={32} height={24}
  fps={20} defaultProps={{}}
  calculateMetadata={async () => ({ durationInFrames: Math.round(20 *
    await getAudioDurationInSeconds(staticFile("音 声.wav"))) })} />);`;

test("audio duration probe rejects URLs before requesting a media file", async () => {
  for (const source of ["https://localhost/audio.wav", "pipe:0", "//host/share.wav", "file:///tmp/foo?x=1"]) {
    await expect(probeLocalAudioDuration(source, tmpdir())).rejects.toThrow("local");
  }
});

if (ffprobe) test("scoped audio duration drives the CLI catalog and native encoded length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-duration-"));
  try {
    const input = join(dir, "input.jsx"), asset = join(dir, "public", "音 声.wav");
    await mkdir(join(dir, "public"));
    await writeFile(asset, wav(2200)); // 275 ms, rounding yields six frames at 20 fps.
    await writeFile(input, entry);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    expect(await probeLocalAudioDuration(asset, dir)).toBe(0.275);
    expect(await probeLocalAudioDuration("public/音 声.wav", dir)).toBe(0.275);
    await expect(probeLocalAudioDuration("public", dir)).rejects.toThrow("ordinary audio file");
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
      const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exit) throw new Error(err);
      return JSON.parse(out);
    };
    expect(await run("compositions", input, "--remotion-entry")).toEqual([
      { id: "AudioClock", folder: [], width: 32, height: 24, fps: 20, durationInFrames: 6 },
    ]);
    if (process.env.RENDRIX_ENGINE) {
      const out = join(dir, "result.mp4");
      await run("render", input, "--remotion-entry", "--renderer", "cpu", "--composition", "AudioClock", "--out", out);
      expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
      const info = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=nb_frames,duration", "-of", "json", out]);
      expect(info.exitCode).toBe(0);
      expect(JSON.parse(info.stdout.toString()).streams).toEqual([{ duration: "0.300000", nb_frames: "6" }]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

const ffmpeg = process.env.RENDRIX_FFMPEG || Bun.which("ffmpeg");
function fixtureCommand(binary: string, ...args: string[]) {
  const r = Bun.spawnSync([binary, "-v", "error", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString();
}

if (ffprobe && ffmpeg) test("first MPEG-TS audio stream sets scoped native composition length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-ts-"));
  try {
    const fname = "二重 音声.ts", input = join(dir, "input.jsx"), path = join(dir, "public", fname);
    await mkdir(join(dir, "public"));
    fixtureCommand(ffmpeg,
      "-f", "lavfi", "-i", "color=size=32x24:rate=20:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.8",
      "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1.6",
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "mpeg2video", "-threads", "1",
      "-c:a", "mp2", "-f", "mpegts", path);
    const info = JSON.parse(fixtureCommand(ffprobe, "-select_streams", "a",
      "-show_entries", "stream=duration,start_time:format=duration", "-of", "json", path));
    const [first, second] = info.streams;
    const firstDuration = Number(first.duration);
    expect(firstDuration).toBeCloseTo(0.8, 1);
    expect(Number(first.start_time)).toBeGreaterThan(1);
    expect(Number(second.duration)).toBeGreaterThan(1.4);
    expect(Number(info.format.duration)).toBeGreaterThan(1.9);
    expect(await probeLocalAudioDuration(path, dir)).toBe(firstDuration);

    await writeFile(input, entry.replace("音 声.wav", fname));
    const run = async (...args: string[]) => {
      const p = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
      const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      if (exit) throw new Error(err);
      return JSON.parse(out);
    };
    expect(await run("compositions", input, "--remotion-entry")).toEqual([
      { id: "AudioClock", width: 32, height: 24, fps: 20, folder: [], durationInFrames: 16 },
    ]);
    if (process.env.RENDRIX_ENGINE) {
      const output = join(dir, "first-track-length.mp4");
      await run("render", input, "--remotion-entry", "--renderer", "cpu", "--composition", "AudioClock", "--out", output);
      expect(JSON.parse(fixtureCommand(ffprobe, "-select_streams", "v:0",
        "-show_entries", "stream=nb_frames,duration", "-of", "json", output)).streams)
        .toEqual([{ duration: "0.800000", nb_frames: "16" }]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

if (ffprobe && ffmpeg) test("MKA fallback does not mistake the other track or a delayed endpoint for audio length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-mka-"));
  try {
    const source = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.8"];
    const single = join(dir, "single.mka"), double = join(dir, "double.mka"), delayed = join(dir, "delayed.mka");
    fixtureCommand(ffmpeg, ...source, "-c:a", "pcm_s16le", single);
    fixtureCommand(ffmpeg, ...source, "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1.6",
      "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", double);
    fixtureCommand(ffmpeg, ...source, "-af", "asetpts=PTS+1/TB", "-c:a", "pcm_s16le", delayed);
    expect(await probeLocalAudioDuration(single, dir)).toBe(0.8);
    for (const [file, containerSeconds] of [[double, 1.6], [delayed, 1.8]] as const) {
      const metadata = JSON.parse(fixtureCommand(ffprobe, "-show_entries",
        "stream=duration:format=duration", "-of", "json", file));
      expect(Number(metadata.format.duration)).toBe(containerSeconds);
      // A demuxer version supplying the actual per-track duration takes the
      // authoritative stream path, not the container fallback.
      if (Number(metadata.streams[0].duration) > 0) {
        expect(await probeLocalAudioDuration(file, dir)).toBeCloseTo(0.8, 2);
      } else {
        await expect(probeLocalAudioDuration(file, dir)).rejects.toThrow("could not determine the audio stream duration");
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
