import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { combineChunks, extractMp4Captions, listMp4CaptionTracks, makeCancelSignal, render } from "../packages/rendrix/src/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
function run(binary: string, args: string[]) {
  const proc = Bun.spawnSync([binary, "-v", "error", ...args]);
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return proc.stdout;
}
function makeClip(output: string, frames: number, color: string, width = 64, audio = false, fps = 30) {
  run(ffmpeg, ["-f", "lavfi", "-i", `color=c=${color}:s=${width}x64:r=${fps}`,
    ...(audio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.2"] : []),
    "-frames:v", String(frames), "-c:v", "libx264", "-threads", "1", "-bf", "2", "-pix_fmt", "yuv420p", "-video_track_timescale", String(512 * fps),
    ...(audio ? ["-c:a", "aac"] : ["-an"]), output]);
}
const decodeFrames = (file: string, pixelFormat: string) => run(ffmpeg, ["-i", file, "-map", "0:v:0", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", pixelFormat, "pipe:1"]);
const frames = (file: string) => decodeFrames(file, "rgb24");
function hashes(file: string) {
  return run(ffprobe, ["-select_streams", "v:0", "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=data_hash:packet_side_data=", "-of", "default=nw=1:nk=1", file]).toString().trim().split(/\r?\n/u);
}

function makeWav(output: string, duration: number, sampleRate = 44100, channels = 1, encoding = "pcm_s16le") {
  run(ffmpeg, ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=${sampleRate}:duration=${duration}`,
    "-ac", String(channels), "-c:a", encoding, output]);
}
function verifySoundtrack(file: string, expectedSamples: number, rate = 48000) {
  const data = run(ffprobe, ["-select_streams", "a", "-show_entries",
    "stream=codec_name,channels,sample_rate,time_base,start_pts,duration_ts", "-of", "json", file]);
  expect(JSON.parse(data.toString()).streams).toEqual([{
    codec_name: "aac", sample_rate: String(rate), channels: 2, time_base: `1/${rate}`, start_pts: 0, duration_ts: expectedSamples,
  }]);
  const decoded = run(ffmpeg, ["-i", file, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
  // The AAC decoder can produce extra padding beyond the MP4 edit end.
  expect(decoded.length).toBeGreaterThanOrEqual(expectedSamples * 4);
  return decoded;
}
function maxLeftChannel(bytes: Buffer, from: number, until: number) {
  let max = 0;
  for (let i = from; i < until; i++) max = Math.max(Math.abs(bytes.readInt16LE(i * 4)), max);
  return max;
}

test("combineChunks trims or pads PCM16/24 narration WAV at seven input rates and preserves video packets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-sound-"));
  try {
    const first = join(dir, "a.mp4"), second = join(dir, "b.mp4"), wav = join(dir, "ミックス 'tone'.wav");
    const options = { videoFiles: [first, second], codec: "h264", fps: 30, framesPerChunk: 6, compositionDurationInFrames: 10 } as const;
    makeClip(first, 6, "red");
    makeClip(second, 4, "blue");
    const expected = [...hashes(first), ...hashes(second)];
    for (const [label, duration, rate, channels, padded, encoding] of [
      ["padded", 0.12, 44100, 1, true], ["trimmed", 0.65, 48000, 2, false],
      ["tts-padded", 0.12, 24000, 1, true], ["tts-trimmed", 0.65, 24000, 2, false],
      ["voice-16k", 0.12, 16000, 1, true], ["voice-22k", 0.65, 22050, 2, false],
      ["voice-32k", 0.12, 32000, 1, true], ["studio-96k", 0.65, 96000, 2, false],
      ["studio-24bit-mono", 0.12, 48000, 1, true, "pcm_s24le"],
      ["studio-24bit-stereo", 0.65, 96000, 2, false, "pcm_s24le"],
    ] as const) {
      await rm(wav, { force: true });
      makeWav(wav, duration, rate, channels, encoding);
      const outputLocation = join(dir, label + ".mp4");
      await combineChunks({ ...options, outputLocation, audioWav: wav });
      expect(hashes(outputLocation)).toEqual(expected);
      const pcm = verifySoundtrack(outputLocation, 16000);
      expect(maxLeftChannel(pcm, 1024, 2048)).toBeGreaterThan(1000);
      if (padded) expect(maxLeftChannel(pcm, 13700, 14500)).toBeLessThan(10);
      else expect(maxLeftChannel(pcm, 13700, 14500)).toBeGreaterThan(1000);
    }
    const outputLocation = join(dir, "padded.mp4");
    const before = await readFile(outputLocation);
    await expect(combineChunks({ ...options, outputLocation, audioWav: wav, sampleRate: 96000, force: true }))
      .rejects.toThrow("sampleRate requires 44100 or 48000");
    await expect(combineChunks({ ...options, outputLocation, sampleRate: 44100, force: true }))
      .rejects.toThrow("sampleRate requires audioWav");
    expect(await readFile(outputLocation)).toEqual(before);
    await rm(wav, { force: true });
    makeWav(wav, 0.12, 44100, 1, "pcm_f32le");
    await expect(combineChunks({ ...options, outputLocation, audioWav: wav, force: true })).rejects.toThrow("16- or 24-bit PCM WAV");
    expect((await readFile(outputLocation)).equals(before)).toBe(true);
    await rm(wav, { force: true });
    makeWav(wav, 0.12, 88200);
    await expect(combineChunks({ ...options, outputLocation, audioWav: wav, force: true })).rejects.toThrow("16- or 24-bit PCM WAV");
    expect((await readFile(outputLocation)).equals(before)).toBe(true);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 45_000);

test("combineChunks preserves two silent H.264 chunks' packets and decoded frame order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-"));
  try {
    const first = join(dir, "part 'one'.mp4"), second = join(dir, "映像 二.mp4"), output = join(dir, "joined.mp4");
    makeClip(first, 6, "red");
    makeClip(second, 4, "blue");
    await combineChunks({ videoFiles: [first, second], outputLocation: output, audioFiles: [], codec: "h264",
      fps: 30, framesPerChunk: 6, compositionDurationInFrames: 10, preferLossless: false });
    const actual = frames(output);
    expect(actual.length).toBe(64 * 64 * 3 * 10);
    expect(actual.equals(Buffer.concat([frames(first), frames(second)]))).toBe(true);
    expect(hashes(output)).toEqual([...hashes(first), ...hashes(second)]);
    expect(actual[0]).toBeGreaterThan(230);
    expect(actual[64 * 64 * 3 * 6 + 2]).toBeGreaterThan(230);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test("combineChunks rejects wrong frame counts, audio, mismatches and cancellation without replacing output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-failure-"));
  try {
    const first = join(dir, "first.mp4"), wide = join(dir, "wide.mp4"),
      audio = join(dir, "audio.mp4"), outputLocation = join(dir, "existing.mp4");
    makeClip(first, 6, "red");
    makeClip(wide, 4, "blue", 80);
    makeClip(audio, 4, "blue", 64, true);
    await writeFile(outputLocation, "previous file");
    const options = { videoFiles: [first, wide], outputLocation, codec: "h264", fps: 30, framesPerChunk: 6, compositionDurationInFrames: 10 } as const;
    await expect(combineChunks(options)).rejects.toThrow("already exists");
    await expect(combineChunks({ ...options, force: true })).rejects.toThrow("mismatched encoding parameters");
    await expect(combineChunks({ ...options, videoFiles: [first, audio], force: true })).rejects.toThrow("audio-free MP4");
    await expect(combineChunks({ ...options, videoFiles: [wide, first], force: true })).rejects.toThrow("Expected 6 video packets but found 4");
    const rotated = join(dir, "rotated.mp4");
    run(ffmpeg, ["-display_rotation", "90", "-i", first, "-map", "0:v:0", "-c:v", "copy", rotated]);
    await expect(combineChunks({ ...options, videoFiles: [rotated, wide], force: true })).rejects.toThrow("display rotation");
    const nonCfr = join(dir, "nonconstant.mp4");
    // Keep frame count and overall duration but move one presentation timestamp
    // off the frame grid. Stream rate hints can still report 30 fps.
    run(ffmpeg, ["-i", first, "-map", "0:v:0", "-c:v", "copy", "-bsf:v",
      "setts=pts=PTS+256*eq(N\\,2):dts=DTS", "-video_track_timescale", "15360", nonCfr]);
    await expect(combineChunks({ ...options, videoFiles: [nonCfr, wide], force: true })).rejects.toThrow("nonconstant timeline");
    await expect(combineChunks({ ...options, videoFiles: [first], force: true })).rejects.toThrow("matching the frame range");
    const { cancel, cancelSignal } = makeCancelSignal();
    cancel();
    await expect(combineChunks({ ...options, force: true, cancelSignal })).rejects.toThrow();
    expect((await readFile(outputLocation)).toString()).toBe("previous file");
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-combine-"))).toBe(false);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("joins actual 29-fps native frame ranges, including a one-frame last chunk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-native-"));
  try {
    const input = join(dir, "scene.js");
    await Bun.write(input, `
      import { useCurrentFrame } from ${JSON.stringify(new URL("../packages/rendrix/src/index.tsx", import.meta.url).href)};
      import React from ${JSON.stringify(import.meta.resolve("react"))};
      export const config = { width:64, height:64, fps:29, durationInFrames:22 };
      export default function Scene() {
        const f = useCurrentFrame();
        return React.createElement("div", { style:{width:64,height:64,backgroundColor:"rgb(" + f * 10 + ",0,100)"} });
      }
    `);
    const videoFiles: string[] = [];
    const endExclusive = 20;
    for (let startFrame = 4; startFrame < endExclusive; startFrame += 3) {
      const out = join(dir, `range-${startFrame}.mp4`);
      await render({ input, out, renderer: "cpu", muted: true, startFrame, endFrame: Math.min(startFrame + 3, endExclusive) });
      videoFiles.push(out);
    }
    const outputLocation = join(dir, "joined-native.mp4");
    await combineChunks({ videoFiles, outputLocation, codec: "h264", fps: 29, framesPerChunk: 3, compositionDurationInFrames: 22, frameRange: [4, 19] });
    expect(frames(outputLocation).equals(Buffer.concat(videoFiles.map(frames)))).toBe(true);
    expect(hashes(outputLocation)).toEqual(videoFiles.flatMap(hashes));
    const audioWav = join(dir, "mix.wav"), soundOutput = join(dir, "joined-native-sound.mp4");
    makeWav(audioWav, 0.8);
    await combineChunks({ videoFiles, outputLocation: soundOutput, audioWav, codec: "h264", fps: 29,
      framesPerChunk: 3, compositionDurationInFrames: 22, frameRange: [4, 19] });
    expect(hashes(soundOutput)).toEqual(videoFiles.flatMap(hashes));
    const pcm = verifySoundtrack(soundOutput, Math.round(16 * 48000 / 29));
    const cut = Math.round(3 * 48000 / 29);
    expect(maxLeftChannel(pcm, cut - 400, cut)).toBeGreaterThan(1000);
    expect(maxLeftChannel(pcm, cut, cut + 400)).toBeGreaterThan(1000);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 45_000);


function verifyChapters(file: string, fps: number, frameCount: number, chapters: readonly { startFrame: number; title: string }[]) {
  const data = JSON.parse(run(ffprobe, ["-show_entries", "chapter=start_time,end_time:chapter_tags=title",
    "-of", "json", file]).toString());
  expect(data.chapters).toHaveLength(chapters.length);
  for (const [i, chapter] of chapters.entries()) {
    const got = data.chapters[i];
    expect(got.tags.title).toBe(chapter.title);
    expect(Math.abs(Number(got.start_time) - chapter.startFrame / fps)).toBeLessThan(0.001);
    expect(Math.abs(Number(got.end_time) - (chapters[i + 1]?.startFrame ?? frameCount) / fps)).toBeLessThan(0.001);
  }
}

test("combines chaptered 29-fps chunks without changing encoded pictures or audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-chapters-"));
  try {
    const first = join(dir, "first.mp4"), second = join(dir, "second.mp4"), wav = join(dir, "mix.wav");
    makeClip(first, 6, "red", 64, false, 29);
    makeClip(second, 4, "blue", 64, false, 29);
    makeWav(wav, 0.4, 24000);
    const chapters = [{ startFrame: 0, title: "はじめ #1" }, { startFrame: 3, title: "中間;問=二" },
      { startFrame: 6, title: "次のチャンク" }];
    const common = { videoFiles: [first, second], codec: "h264", fps: 29, framesPerChunk: 6,
      compositionDurationInFrames: 20, frameRange: [4, 13] } as const;
    const sourceChapters = [{ startFrame: 0, title: "cut prefix" }, { startFrame: 2, title: chapters[0]!.title },
      { startFrame: 7, title: chapters[1]!.title }, { startFrame: 10, title: chapters[2]!.title },
      { startFrame: 14, title: "cut ending" }];
    const packets = (file: string, specifier: string) => run(ffprobe, ["-select_streams", specifier,
      "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=",
      "-of", "compact", file]);
    const captionsFile = join(dir, "29.srt");
    await Bun.write(captionsFile, "1\n00:00:00,042 --> 00:00:00,275\n二十九\n");
    for (const [label, audioWav, sampleRate] of [["silent", undefined, undefined], ["sound", wav, 48000],
      ["sound-44100", wav, 44100]] as const) {
      const plain = join(dir, label + ".mp4"), outputLocation = join(dir, label + "-chapters.mp4");
      await combineChunks({ ...common, outputLocation: plain, audioWav, sampleRate });
      await combineChunks({ ...common, outputLocation, audioWav, sampleRate, chapters,
        captionTracks: [{ captionsFile, language: "jpn" }] });
      expect((await extractMp4Captions({ input: outputLocation })).cues)
        .toEqual([{ startMs: 42, endMs: 275, text: "二十九" }]);
      verifyChapters(outputLocation, 29, 10, chapters);
      expect(packets(outputLocation, "v:0").equals(packets(plain, "v:0"))).toBe(true);
      if (audioWav !== undefined) {
        expect(packets(outputLocation, "a:0").equals(packets(plain, "a:0"))).toBe(true);
        const expectedRate = sampleRate ?? 48000;
        verifySoundtrack(outputLocation, Math.round(10 * expectedRate / 29), expectedRate);
      }
      const packed = join(dir, label + "-source-chapters.mp4");
      await combineChunks({ ...common, outputLocation: packed, audioWav, sampleRate, sourceChapters,
        captionTracks: [{ captionsFile, language: "jpn" }] });
      verifyChapters(packed, 29, 10, chapters);
      expect((await extractMp4Captions({ input: packed })).cues)
        .toEqual([{ startMs: 42, endMs: 275, text: "二十九" }]);
      expect(packets(packed, "v:0").equals(packets(plain, "v:0"))).toBe(true);
      if (audioWav !== undefined) {
        expect(packets(packed, "a:0").equals(packets(plain, "a:0"))).toBe(true);
      }
      const before = await readFile(outputLocation);
      await expect(combineChunks({ ...common, outputLocation, force: true, chapters, sourceChapters }))
        .rejects.toThrow("Choose either chapters");
      await expect(combineChunks({ ...common, outputLocation, force: true,
        sourceChapters: [sourceChapters[0]!, { startFrame: 20, title: "invalid even outside the cut" }] }))
        .rejects.toThrow("Invalid source chapter");
      for (const startFrame of [0, 10, 14]) {
        await expect(combineChunks({ ...common, outputLocation, audioWav, force: true,
          chapters: [chapters[0]!, { startFrame, title: "outside" }] })).rejects.toThrow("within the output frames");
      }
      expect((await readFile(outputLocation)).equals(before)).toBe(true);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("joins high-chroma H.264 with odd dimensions and preserves encoded packets and decoded pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-chroma-"));
  try {
    const fps = 29, tick = 512, total = 9;
    const wav = join(dir, "音声.wav");
    makeWav(wav, 0.4, 24000);
    const chapters = [{ startFrame: 0, title: "はじめ" }, { startFrame: 6, title: "続き" }];
    const chapterFile = join(dir, "章.json");
    await writeFile(chapterFile, JSON.stringify(chapters));
    const clip = (file: string, pixel: string, size: string, count: number, offset: number) => run(ffmpeg, [
      "-f", "lavfi", "-i", `testsrc=size=${size}:rate=${fps},trim=start_frame=${offset},setpts=PTS-STARTPTS`,
      "-frames:v", String(count), "-c:v", "libx264", "-threads", "1", "-bf", "2", "-pix_fmt", pixel,
      "-video_track_timescale", String(tick * fps), "-an", file,
    ]);
    for (const [pixel, width, height] of [["yuv422p", 64, 35], ["yuv444p", 65, 35]] as const) {
      const first = join(dir, `一-${pixel}.mp4`), second = join(dir, `二-${pixel}.mp4`), output = join(dir, `joined-${pixel}.mp4`);
      clip(first, pixel, `${width}x${height}`, 6, 0);
      clip(second, pixel, `${width}x${height}`, 3, 6);
      const options = { videoFiles: [first, second], outputLocation: output, codec: "h264",
        fps, framesPerChunk: 6, compositionDurationInFrames: total, audioWav: wav, chapters } as const;
      const cli = Bun.spawnSync([process.execPath, fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url)),
        "combine-chunks", "--out", output, "--fps", String(fps), "--frames-per-chunk", "6", "--duration", String(total),
        "--audio-wav", wav, "--chapters", chapterFile, "--", first, second]);
      if (cli.exitCode !== 0) throw new Error(cli.stderr.toString());
      expect(JSON.parse(cli.stdout.toString())).toEqual({ out: output, chunks: 2, frames: total, fps });
      const streams = JSON.parse(run(ffprobe, ["-select_streams", "v:0", "-show_entries",
        "stream=width,height,pix_fmt,start_pts,duration_ts,time_base", "-of", "json", output]).toString()).streams;
      expect(streams).toEqual([{ width, height, pix_fmt: pixel, time_base: `1/${tick * fps}`,
        start_pts: 0, duration_ts: total * tick }]);
      expect(hashes(output)).toEqual([...hashes(first), ...hashes(second)]);
      const actual = frames(output);
      expect(actual.length).toBe(width * height * 3 * total);
      expect(actual.equals(Buffer.concat([frames(first), frames(second)]))).toBe(true);
      verifyChapters(output, fps, total, chapters);
      verifySoundtrack(output, Math.round(total * 48000 / fps));
      if (pixel === "yuv444p") {
        const silent = join(dir, "silent.mp4");
        await combineChunks({ ...options, outputLocation: silent, audioWav: undefined, chapters: undefined });
        expect(hashes(silent)).toEqual(hashes(output));
        expect(frames(silent).equals(actual)).toBe(true);
      }
      // Equal frame counts do not make different chroma or geometry compatible.
      const other = join(dir, `other-${pixel}.mp4`);
      if (pixel === "yuv422p") clip(other, "yuv444p", `${width}x${height}`, 3, 6);
      else clip(other, pixel, `${width + 2}x${height}`, 3, 6);
      const before = await readFile(output);
      await expect(combineChunks({ ...options, videoFiles: [first, other], force: true }))
        .rejects.toThrow("mismatched encoding parameters");
      expect((await readFile(output)).equals(before)).toBe(true);
      console.log(`High-chroma join: ${pixel} ${width}x${height}, ${total} packets and decoded pictures identical, AAC and chapters verified`);
    }
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);


test.skipIf(process.platform === "win32")("combine-chunks refuses to publish when another process replaces the narration WAV", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-audio-revision-"));
  try {
    const first = join(dir, "a.mp4"), wav = join(dir, "mix.wav"), output = join(dir, "out.mp4");
    const replacement = join(dir, "mix-new.wav"), wrapper = join(dir, "ffmpeg-wrapper");
    makeClip(first, 4, "blue");
    makeWav(wav, 0.2);
    makeWav(replacement, 0.5);
    const replacementBytes = await readFile(replacement);
    await combineChunks({ videoFiles: [first], outputLocation: output, codec: "h264", fps: 30,
      framesPerChunk: 4, compositionDurationInFrames: 4, audioWav: wav });
    const before = await readFile(output);
    await writeFile(wrapper, '#!/bin/sh\nmv "$REPLACEMENT_WAV" "$MIX_WAV" || exit $?\nexec "$REAL_FFMPEG" "$@"\n', { mode: 0o755 });
    const proc = Bun.spawnSync([
      process.execPath, fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url)), "combine-chunks",
      "--out", output, "--fps", "30", "--frames-per-chunk", "4", "--duration", "4",
      "--audio-wav", wav, "--force", "--", first,
    ], { env: { ...process.env, RENDRIX_FFMPEG: wrapper, REAL_FFMPEG: ffmpeg, REPLACEMENT_WAV: replacement, MIX_WAV: wav } });
    expect(proc.exitCode).not.toBe(0);
    expect(proc.stderr.toString()).toContain("Soundtrack changed during chunk joining");
    expect(await readFile(wav)).toEqual(replacementBytes);
    expect(await readFile(output)).toEqual(before);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-combine-"))).toBe(false);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test("combine-chunks CLI joins local files in argument order without clobbering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-cli-"));
  try {
    const first = join(dir, "-先頭.mp4"), second = join(dir, "two.mp4"), output = join(dir, "out.mp4");
    makeClip(first, 4, "blue");
    makeClip(second, 2, "red");
    makeWav(join(dir, "mix.wav"), 0.3, 24000);
    const chapters = [{ startFrame: 0, title: "はじめ" }, { startFrame: 4, title: "続き" }];
    await writeFile(join(dir, "章.json"), JSON.stringify(chapters));
    await writeFile(join(dir, "元.json"), JSON.stringify([{ startFrame: 0, title: "省略" },
      { startFrame: 3, title: chapters[0]!.title }, { startFrame: 9, title: chapters[1]!.title }]));
    await writeFile(join(dir, "bad.json"), "{");
    const cli = (args: string[]) => Bun.spawnSync([
      process.execPath, fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url)), "combine-chunks", ...args,
    ], { cwd: dir });
    const flags = ["--out", "out.mp4", "--fps", "30", "--frames-per-chunk", "4", "--duration", "11",
      "--frames", "5-", "--audio-wav", "mix.wav", "--chapters", "章.json"];
    const inputs = ["--", "-先頭.mp4", "two.mp4"];
    const wrote = cli([...flags, ...inputs]);
    if (wrote.exitCode) throw new Error(wrote.stderr.toString());
    const joinedResult = JSON.parse(wrote.stdout.toString());
    expect(joinedResult).toEqual({ out: expect.any(String), chunks: 2, frames: 6, fps: 30 });
    expect(await realpath(joinedResult.out)).toBe(await realpath(output));
    expect(hashes(output)).toEqual([...hashes(first), ...hashes(second)]);
    verifySoundtrack(output, 9600);
    verifyChapters(output, 30, 6, chapters);
    const sourceFlags = flags.slice(0, -2).map(flag => flag === "out.mp4" ? "packed.mp4" : flag);
    const packed = cli([...sourceFlags, "--source-chapters", "元.json", ...inputs]);
    if (packed.exitCode) throw new Error(packed.stderr.toString());
    verifyChapters(join(dir, "packed.mp4"), 30, 6, chapters);
    expect(hashes(join(dir, "packed.mp4"))).toEqual(hashes(output));
    console.log("Joined chunk source chapters use the packed frame clock, with picture/audio packets unchanged");
    const before = await readFile(output);
    const protectedOutput = cli([...flags, ...inputs]);
    expect(protectedOutput.exitCode).not.toBe(0);
    expect(protectedOutput.stderr.toString()).toContain("already exists");
    expect((await readFile(output)).equals(before)).toBe(true);
    const replace = cli([...flags, "--force", ...inputs]);
    expect(replace.exitCode).toBe(0);
    expect(hashes(output)).toEqual([...hashes(first), ...hashes(second)]);
    for (const [args, error] of [
      [[...flags, "--fps", "10", ...inputs], "Pass --fps only once"],
      [[...flags, "--source-chapters", "元.json", "--force", ...inputs], "Choose either --chapters or --source-chapters"],
      [[...flags.slice(0, -1), "bad.json", "--force", ...inputs], "UTF-8 JSON"],
      [[...flags, "--renderer", "cpu", ...inputs], "--renderer"],
      [[...flags, "--", "https://example.invalid/one.mp4"], "requires local file paths"],
    ] as const) {
      const rejected = cli([...args]);
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr.toString()).toContain(error);
    }
    const safeBefore = await readFile(output);
    makeClip(join(dir, "wrong-length.mp4"), 1, "blue");
    for (const [badName, detail] of [
      ["wrong-length.mp4", "Expected 2 video packets but found 1"],
      ["missing.mp4", "ENOENT"],
    ] as const) {
      const badInput = cli([...flags, "--force", "--", "-先頭.mp4", badName]);
      expect(badInput.exitCode).not.toBe(0);
      const stderr = badInput.stderr.toString();
      expect(stderr).toContain("Video chunk 2/2 (source frames 9-10,");
      expect(stderr).toContain(badName);
      expect(stderr).toContain(detail);
      expect(await readFile(output)).toEqual(safeBefore);
    }
    const rateFlags = [...flags, "--sample-rate", "44100", "--force", ...inputs];
    const customRate = cli(rateFlags);
    if (customRate.exitCode) throw new Error(customRate.stderr.toString());
    verifySoundtrack(output, 8820, 44100);
    expect(hashes(output)).toEqual([...hashes(first), ...hashes(second)]);
    verifyChapters(output, 30, 6, chapters);
    const customBytes = await readFile(output);
    for (const [args, error] of [
      [[...flags, "--sample-rate", "96000", "--force", ...inputs], "--sample-rate requires 44100 or 48000"],
      [[...flags.filter(arg => arg !== "--audio-wav" && arg !== "mix.wav"), "--sample-rate", "44100", "--force", ...inputs],
        "--sample-rate requires --audio-wav"],
    ] as const) {
      const rejected = cli([...args]);
      expect(rejected.exitCode).not.toBe(0);
      expect(rejected.stderr.toString()).toContain(error);
      expect(await readFile(output)).toEqual(customBytes);
    }
    const beforeSubtitles = join(dir, "baseline.mp4");
    await writeFile(beforeSubtitles, await readFile(output));
    const subtitleDir = join(dir, "subtitles");
    await Bun.write(join(subtitleDir, "ja.srt"), "1\n00:00:00,071 --> 00:00:00,171\n切り替え\n");
    await Bun.write(join(subtitleDir, "en.vtt"), "WEBVTT\n\n00:00.018 --> 00:00.100\nFirst part\n");
    const trackFile = join(subtitleDir, "tracks.json");
    await Bun.write(trackFile, JSON.stringify([{ captionsFile: "ja.srt", language: "jpn" },
      { captionsFile: "en.vtt", language: "eng" }]));
    const add = () => cli([...flags, "--caption-manifest", trackFile, "--sample-rate", "44100", "--force", ...inputs]);
    const joined = add();
    if (joined.exitCode) throw new Error(joined.stderr.toString());
    expect((await listMp4CaptionTracks({ input: output })).map(x => [x.language, x.isDefault]))
      .toEqual([["jpn", true], ["eng", false]]);
    expect((await extractMp4Captions({ input: output, track: 0 })).cues)
      .toEqual([{ startMs: 71, endMs: 171, text: "切り替え" }]);
    expect((await extractMp4Captions({ input: output, track: 1 })).cues)
      .toEqual([{ startMs: 18, endMs: 100, text: "First part" }]);
    verifyChapters(output, 30, 6, chapters);
    verifySoundtrack(output, 8820, 44100);
    const packets = (path: string, stream: string) => run(ffprobe, ["-select_streams", stream, "-show_packets",
      "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=skip_samples,discard_padding",
      "-of", "compact=p=0", path]);
    for (const stream of ["v:0", "a:0"]) {
      const original = packets(beforeSubtitles, stream);
      expect(original.length).toBeGreaterThan(0);
      expect(packets(output, stream)).toEqual(original);
    }
    const verified = await readFile(output);
    await Bun.write(join(subtitleDir, "en.vtt"), "WEBVTT\n\n00:00.018 --> 00:00.100\n<b>Bad markup</b>\n");
    const bad = add();
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stderr.toString()).toContain("plain text");
    expect(await readFile(output)).toEqual(verified);
    expect((await readdir(dir)).find(p => p.startsWith(".rendrix-combine-"))).toBeUndefined();
    console.log("Joined chunk subtitles retain the output clock and existing AAC, video packets, and chapters");
    const help = cli(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain("Usage: rendrix combine-chunks");
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

function makeHevcClip(output: string, count: number, color: string, pixelFormat: string, tag = "hvc1") {
  run(ffmpeg, ["-f", "lavfi", "-i", `color=c=${color}:s=64x64:r=30,format=${pixelFormat}`,
    "-frames:v", String(count), "-c:v", "libx265", "-preset", "ultrafast",
    "-x265-params", "pools=1:frame-threads=1:bframes=2:open-gop=0:log-level=error",
    "-tag:v", tag, "-video_track_timescale", "15360", "-an", output]);
}

test("H.265 MP4 chunk joins preserve decoded picture order and exact encoded packets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-hevc-"));
  try {
    const first = join(dir, "clip one.mp4"), second = join(dir, "映像2.mp4"), wav = join(dir, "音声.wav");
    makeWav(wav, 0.36);
    const out8 = join(dir, "joined8.mp4"), out10 = join(dir, "joined10.mp4");
    const chapters = [{ startFrame: 0, title: "H.265" }, { startFrame: 6, title: "次" }];
    const options = { videoFiles: [first, second], codec: "h265", fps: 30, framesPerChunk: 6,
      compositionDurationInFrames: 10 } as const;
    for (const [pixels, output] of [["yuv420p", out8], ["yuv420p10le", out10]] as const) {
      makeHevcClip(first, 6, "red", pixels);
      makeHevcClip(second, 4, "blue", pixels);
      const expected = [...hashes(first), ...hashes(second)];
      if (pixels === "yuv420p") {
        await combineChunks({ ...options, outputLocation: output, chapters });
        verifyChapters(output, 30, 10, chapters);
      } else {
        const r = Bun.spawnSync([process.execPath, fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url)),
          "combine-chunks", "--codec", "h265", "--out", output, "--fps", "30", "--frames-per-chunk", "6",
          "--duration", "10", "--audio-wav", wav, "--", first, second]);
        if (r.exitCode) throw new Error(r.stderr.toString());
        expect(JSON.parse(r.stdout.toString())).toEqual({ out: output, chunks: 2, frames: 10, fps: 30 });
        const pcm = verifySoundtrack(output, 16000);
        expect(maxLeftChannel(pcm, 8500, 9500)).toBeGreaterThan(1000);
      }
      expect(JSON.parse(run(ffprobe, ["-select_streams", "v:0", "-show_entries",
        "stream=codec_name,codec_tag_string,pix_fmt", "-of", "json", output]).toString()).streams)
        .toEqual([{ codec_name: "hevc", codec_tag_string: "hvc1", pix_fmt: pixels }]);
      expect(hashes(output)).toEqual(expected);
      expect(frames(output).equals(Buffer.concat([frames(first), frames(second)]))).toBe(true);
      await rm(first);
      await rm(second);
    }
    makeHevcClip(first, 6, "red", "yuv420p10le");
    makeHevcClip(second, 4, "blue", "yuv420p");
    const saved = await readFile(out10);
    await expect(combineChunks({ ...options, outputLocation: out10, force: true })).rejects.toThrow("mismatched encoding parameters");
    await expect(combineChunks({ ...options, codec: "h264", outputLocation: out10, force: true })).rejects.toThrow("H.264 AVC1");
    await rm(second);
    makeHevcClip(second, 4, "blue", "yuv420p10le", "hev1");
    await expect(combineChunks({ ...options, outputLocation: out10, force: true })).rejects.toThrow("H.265 HVC1");
    expect((await readFile(out10)).equals(saved)).toBe(true);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-combine-"))).toBe(false);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 40_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("joins native 10-bit H.265 exports with a one-frame final chunk at 29 fps", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-native-hevc-chunks-"));
  try {
    const input = join(dir, "scene.js");
    await Bun.write(input, `
      import { useCurrentFrame } from ${JSON.stringify(new URL("../packages/rendrix/src/index.tsx", import.meta.url).href)};
      import React from ${JSON.stringify(import.meta.resolve("react"))};
      export const config = {width:64, height:64, fps:29, durationInFrames:8};
      export default function Scene() {
        const f = useCurrentFrame();
        return React.createElement("div", {style:{width:64,height:64,backgroundColor:"rgb(" + (f * 37) + ",20,100)"}});
      }
    `);
    const videoFiles: string[] = [];
    for (const [startFrame, endFrame] of [[1, 3], [3, 5], [5, 6]] as const) {
      const out = join(dir, `chunk-${startFrame}.mp4`);
      await render({ input, out, renderer: "cpu", encoder: "libx265", hevcPixelFormat: "yuv420p10le",
        muted: true, startFrame, endFrame });
      videoFiles.push(out);
    }
    const outputLocation = join(dir, "joined.mp4");
    await combineChunks({ videoFiles, outputLocation, codec: "h265", fps: 29, framesPerChunk: 2,
      compositionDurationInFrames: 8, frameRange: [1, 5] });
    expect(hashes(outputLocation)).toEqual(videoFiles.flatMap(hashes));
    expect(frames(outputLocation).equals(Buffer.concat(videoFiles.map(frames)))).toBe(true);
    const metadata = run(ffprobe, ["-select_streams", "v:0", "-show_entries",
      "stream=r_frame_rate,start_pts,nb_frames", "-of", "json", outputLocation]);
    expect(JSON.parse(metadata.toString()).streams).toEqual([{ r_frame_rate: "29/1", start_pts: 0, nb_frames: "5" }]);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 35_000);

test.each(["yuv420p", "yuv420p10le"] as const)("AV1 MP4 chunk join preserves %s AV01 payloads and aligned audio", async pixelFormat => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chunks-av1-"));
  try {
    const first = join(dir, "part 0.mp4"), second = join(dir, "part 1.mp4"), another = join(dir, "different.mp4");
    const wav = join(dir, "stream.wav"), out = join(dir, "joined.mp4");
    const clip = (file: string, count: number, color: string, format: string) => run(ffmpeg, [
      "-f", "lavfi", "-i", `color=c=${color}:s=64x64:r=30,format=${format}`,
      "-frames:v", String(count), "-c:v", "libaom-av1", "-cpu-used", "8", "-lag-in-frames", "0", "-threads", "1",
      "-tag:v", "av01", "-video_track_timescale", "15360", "-an", file,
    ]);
    clip(first, 4, "red", pixelFormat);
    clip(second, 3, "blue", pixelFormat);
    makeWav(wav, 0.3);
    const chapters = [{ startFrame: 0, title: "AV1" }, { startFrame: 4, title: "後半" }];
    const chapterFile = join(dir, "chapters.json");
    await writeFile(chapterFile, JSON.stringify(chapters));
    const r = Bun.spawnSync([process.execPath, fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url)),
      "combine-chunks", "--codec", "av1", "--out", out, "--fps", "30", "--duration", "7", "--frames-per-chunk", "4",
      "--audio-wav", wav, "--chapters", chapterFile, "--", first, second]);
    if (r.exitCode) throw new Error(r.stderr.toString());
    expect(JSON.parse(r.stdout.toString())).toEqual({ out, chunks: 2, frames: 7, fps: 30 });
    expect(hashes(out)).toEqual([...hashes(first), ...hashes(second)]);
    expect(decodeFrames(out, pixelFormat).equals(Buffer.concat([decodeFrames(first, pixelFormat), decodeFrames(second, pixelFormat)]))).toBe(true);
    const metadata = run(ffprobe, ["-select_streams", "v:0", "-show_entries", "stream=codec_name,codec_tag_string,pix_fmt",
      "-of", "json", out]);
    expect(JSON.parse(metadata.toString()).streams).toEqual([{ codec_name: "av1", codec_tag_string: "av01", pix_fmt: pixelFormat }]);
    verifyChapters(out, 30, 7, chapters);
    const decoded = verifySoundtrack(out, 11200);
    expect(maxLeftChannel(decoded, 6000, 7300)).toBeGreaterThan(1000);
    const before = await readFile(out);
    clip(another, 3, "blue", pixelFormat === "yuv420p" ? "yuv420p10le" : "yuv420p");
    await expect(combineChunks({ videoFiles: [first, another], outputLocation: out, codec: "av1", fps: 30,
      framesPerChunk: 4, compositionDurationInFrames: 7, force: true })).rejects.toThrow("mismatched encoding parameters");
    expect((await readFile(out)).equals(before)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);


test.skipIf(!process.env.RENDRIX_ENGINE)("joins native 10-bit AV1 exports with a one-frame final chunk at 29 fps", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-native-av1-ten-chunks-"));
  try {
    const input = join(dir, "scene.js");
    await Bun.write(input, `
      import { useCurrentFrame } from ${JSON.stringify(new URL("../packages/rendrix/src/index.tsx", import.meta.url).href)};
      import React from ${JSON.stringify(import.meta.resolve("react"))};
      export const config = {width:64, height:64, fps:29, durationInFrames:8};
      export default function Scene() {
        const f = useCurrentFrame();
        return React.createElement("div", {style:{width:64,height:64,backgroundColor:"rgb(" + (f * 37) + ",20,100)"}});
      }
    `);
    const videoFiles: string[] = [];
    for (const [startFrame, endFrame] of [[1, 3], [3, 5], [5, 6]] as const) {
      const out = join(dir, `chunk-${startFrame}.mp4`);
      await render({ input, out, renderer: "cpu", encoder: "libaom-av1", av1PixelFormat: "yuv420p10le",
        av1Preset: "draft", colorSpace: "bt709", muted: true, startFrame, endFrame });
      videoFiles.push(out);
    }
    const out = join(dir, "joined.mp4");
    await combineChunks({ videoFiles, outputLocation: out, codec: "av1", fps: 29, framesPerChunk: 2,
      compositionDurationInFrames: 8, frameRange: [1, 5] });
    expect(hashes(out)).toEqual(videoFiles.flatMap(hashes));
    expect(decodeFrames(out, "yuv420p10le").equals(Buffer.concat(videoFiles.map(file => decodeFrames(file, "yuv420p10le"))))).toBe(true);
    const metadata = run(ffprobe, ["-select_streams", "v:0", "-show_entries",
      "stream=codec_tag_string,pix_fmt,r_frame_rate,start_pts,nb_frames,color_space,color_transfer,color_primaries", "-of", "json", out]);
    expect(JSON.parse(metadata.toString()).streams).toEqual([{ codec_tag_string: "av01", pix_fmt: "yuv420p10le",
      r_frame_rate: "29/1", start_pts: 0, nb_frames: "5", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709" }]);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 40_000);
