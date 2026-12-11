import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMedia, selectComposition, type RenderMediaProgress } from "rendrix/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/render-media.jsx", import.meta.url));
const inputProps = { colors: ["#000000", "#ffffff", "#000000", "#ffffff", "#000000"] };
const options = { input, inputProps, composition: { id: "Native" }, codec: "h264",
  outputLocation: "unused.mp4", renderer: "cpu" } as const;

test("native renderMedia rejects unsupported migration options before evaluating input", async () => {
  await expect(renderMedia({ ...options, ...{ concurrency: 2 } })).rejects.toThrow("Unsupported native renderMedia option");
  await expect(renderMedia({ ...options, ...({ onProgress: 42 } as object) })).rejects.toThrow("onProgress must be a function");
  await expect(renderMedia({ ...options, ...({ onStart: 42 } as object) })).rejects.toThrow("onStart must be a function");
  await expect(renderMedia({ ...options, ...({ onNativeProgress: 42 } as object) })).rejects.toThrow("onNativeProgress must be a function");
  await expect(renderMedia({ ...options, input: "https://example.com/bundle.js" })).rejects.toThrow("trusted local");
  await expect(renderMedia({ ...options, outputLocation: "unused.webm" })).rejects.toThrow("local .mp4");
  await expect(renderMedia({ ...options, frameRange: [3, 1] })).rejects.toThrow("inclusive range");
  await expect(renderMedia({ ...options, frameRange: [] })).rejects.toThrow("nonempty");
  await expect(renderMedia({ ...options, frameRange: [[0, 2], [2, 3]] })).rejects.toThrow("must not overlap");
  await expect(renderMedia({ ...options, frameRange: [[3, 4], [0, 1]] })).rejects.toThrow("must be ordered");
  await expect(renderMedia({ ...options, frameRange: [[0, null], [3, 4]] })).rejects.toThrow("must be last");
  await expect(renderMedia({ ...options, frameRange: [[0, 0], [5, null]] })).rejects.toThrow("inside the composition");
  await expect(renderMedia({ ...options, frameRange: [3, 5] })).rejects.toThrow("inside the composition");
  await expect(renderMedia({ ...options, composition: { id: "Missing" } })).rejects.toThrow("Unknown composition");
});

test("native renderMedia validates the lossless preference without changing the requested container", async () => {
  const base = { ...options, input: "missing.jsx", preferLossless: true } as const;
  await expect(renderMedia({ ...base, ...({ preferLossless: "true" } as object) })).rejects.toThrow("must be a boolean");
  await expect(renderMedia({ ...base, codec: "vp9", outputLocation: "test.webm" })).rejects.toThrow("cannot prefer lossless");
  await expect(renderMedia({ ...base, codec: "h264-ts", outputLocation: "test.ts" })).rejects.toThrow("cannot prefer lossless");
  await expect(renderMedia({ ...base, codec: "aac", outputLocation: "test.m4a" })).rejects.toThrow("cannot prefer lossless");
  await expect(renderMedia({ ...base, separateAudioTo: "test.aac" })).rejects.toThrow("requires a WAV sidecar");
  await expect(renderMedia({ ...base, audioBitrate: "96k" })).rejects.toThrow("requires compressed audio");
  await expect(renderMedia({ ...base, sampleRate: 44100 })).rejects.toThrow("embedded PCM and Opus stay at 48000 Hz");
});

test("native renderMedia validates in-memory output without creating a paired file", async () => {
  const { outputLocation: _file, ...memory } = options;
  const controller = new AbortController();
  controller.abort(new Error("cancelled before buffer render"));
  await expect(renderMedia({ ...memory, signal: controller.signal })).rejects.toThrow("cancelled before buffer render");
  await expect(renderMedia({ ...memory, outputLocation: null, separateAudioTo: "track.wav" }))
    .rejects.toThrow("requires a file outputLocation");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia returns finalized MP4 and WAV buffers", async () => {
  const { outputLocation: _file, ...memory } = options;
  const frames: number[] = [];
  const times: number[] = [];
  const progress: RenderMediaProgress[] = [];
  const dir = await mkdtemp(join(tmpdir(), "rendrix-buffer-probe-"));
  try {
    const { buffer, contentType } = await renderMedia({ ...memory, frameRange: [[0, 0], [3, 3]],
      onNativeProgress: ({ compositionFrame, elapsedMs }) => {
        frames.push(compositionFrame);
        times.push(elapsedMs);
      },
      onProgress: event => progress.push(event) });
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(contentType).toBe("video/mp4");
    const response = new Response(Uint8Array.from(buffer), { headers: { "Content-Type": contentType } });
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(Buffer.from(await response.arrayBuffer()).equals(buffer)).toBe(true);
    expect(buffer.toString("ascii", 4, 8)).toBe("ftyp");
    expect(frames).toEqual([0, 3]);
    expect(times[1]!).toBeGreaterThanOrEqual(times[0]!);
    expect(progress).toEqual([
      { progress: 0.475, renderedFrames: 1, phase: "rendering", renderedDoneIn: null },
      { progress: 0.95, renderedFrames: 2, phase: "finalizing", renderedDoneIn: times[1]! },
      { progress: 1, renderedFrames: 2, phase: "complete", renderedDoneIn: times[1]! },
    ]);
    const probe = async (name: string, bytes: Buffer) => {
      const path = join(dir, name);
      await Bun.write(path, bytes);
      const ffprobe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe",
        "-v", "error", "-show_streams", "-of", "json", path]);
      if (ffprobe.exitCode !== 0) throw new Error(ffprobe.stderr.toString());
      return JSON.parse(ffprobe.stdout.toString()).streams;
    };
    expect(await probe("buffer.mp4", buffer)).toMatchObject([
      { codec_name: "h264", width: 64, height: 48, nb_frames: "2" },
    ]);
    const aac = await renderMedia({ ...memory, codec: "aac", frameRange: [0, 1] });
    expect(aac.contentType).toBe("audio/aac");
    expect(await probe("buffer.aac", aac.buffer)).toMatchObject([{ codec_name: "aac" }]);
    progress.length = 0;
    const { buffer: wav, contentType: wavType } = await renderMedia({ ...memory, codec: "wav", preferLossless: true,
      outputLocation: null, frameRange: [0, 1], onProgress: event => progress.push(event) });
    expect(progress).toEqual([{ progress: 1, renderedFrames: 0, phase: "complete", renderedDoneIn: null }]);
    expect(wavType).toBe("audio/wav");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(await probe("buffer.wav", wav)).toMatchObject([
      { codec_name: "pcm_s16le", channels: 2, sample_rate: "48000" },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("renderMedia reports the ten slowest acknowledged source frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-frame-timing-"));
  try {
    const input = join(dir, "timed.jsx");
    await Bun.write(input, `
      import React from "react";
      import { Composition, registerRoot, useCurrentFrame } from "remotion";
      const latch = new Int32Array(new SharedArrayBuffer(4));
      function Scene() {
        const frame = useCurrentFrame();
        if (frame === 21) Atomics.wait(latch, 0, 0, 160);
        return <div style={{width:64,height:64,backgroundColor:"blue"}}>{frame}</div>;
      }
      registerRoot(() => <Composition id="Timed" component={Scene} durationInFrames={24} fps={30} width={64} height={64} />);
    `);
    const allowed = new Set([0, 1, 2, 3, 4, 5, 18, 19, 20, 21, 22, 23]);
    const base = { input, composition: { id: "Timed" }, codec: "h264", frameRange: [[0, 5], [18, null]],
      renderer: "cpu", muted: true } as const;
    const memory = await renderMedia(base);
    expect(memory.buffer.toString("ascii", 4, 8)).toBe("ftyp");
    expect(memory.slowestFrames).toHaveLength(10);
    expect(new Set(memory.slowestFrames.map(sample => sample.frame)).size).toBe(10);
    expect(memory.slowestFrames.every(sample => allowed.has(sample.frame) && Number.isFinite(sample.time) && sample.time >= 0)).toBe(true);
    expect(memory.slowestFrames.find(sample => sample.frame === 21)?.time).toBeGreaterThan(150);
    const durations = memory.slowestFrames.map(sample => sample.time);
    expect(durations).toEqual([...durations].sort((a, b) => b - a));
    const file = await renderMedia({ ...base, outputLocation: join(dir, "frame.mp4"), frameRange: 21 });
    expect(file.slowestFrames).toHaveLength(1);
    expect(file.slowestFrames[0]?.frame).toBe(21);
    expect(file.slowestFrames[0]?.time).toBeGreaterThan(150);
    const fromCli = Bun.spawnSync([process.execPath, cli, "render", input, "--remotion-entry", "--composition", "Timed",
      "--renderer", "cpu", "--muted", "--frames", "21-21", "--out", join(dir, "cli.mp4")]);
    if (fromCli.exitCode !== 0) throw new Error(fromCli.stderr.toString());
    const report = JSON.parse(fromCli.stdout.toString());
    expect(report.slowestFrames).toHaveLength(1);
    expect(report.slowestFrames[0]?.frame).toBe(21);
    expect(report.slowestFrames[0]?.time).toBeGreaterThan(150);
    const audio = await renderMedia({ input, composition: { id: "Timed" }, codec: "wav", renderer: "cpu", frameRange: 0 });
    expect(audio.slowestFrames).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia progress only completes after successful file output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-media-progress-"));
  const outputLocation = join(dir, "result.mp4");
  const controller = new AbortController();
  const events: RenderMediaProgress[] = [];
  try {
    await expect(renderMedia({ ...options, outputLocation, signal: controller.signal,
      onProgress(event) {
        events.push(event);
        controller.abort(new Error("stopped after first acknowledgement"));
      },
    })).rejects.toThrow("stopped after first acknowledgement");
    expect(events.length).toBe(1);
    expect(events[0]).toMatchObject({ phase: "rendering", renderedDoneIn: null });
    expect(events[0]!.progress).toBeLessThan(1);
    expect(await Bun.file(outputLocation).exists()).toBe(false);

    events.length = 0;
    const published: boolean[] = [];
    const result = await renderMedia({ ...options, outputLocation, frameRange: 0,
      onProgress(event) { events.push(event); published.push(existsSync(outputLocation)); },
    });
    expect(result).toMatchObject({ buffer: null, contentType: "video/mp4" });
    expect(events).toEqual([
      { progress: 0.95, renderedFrames: 1, phase: "finalizing", renderedDoneIn: expect.any(Number) },
      { progress: 1, renderedFrames: 1, phase: "complete", renderedDoneIn: events[0]!.renderedDoneIn },
    ]);
    expect(published).toEqual([false, true]);

    const previous = await readFile(outputLocation);
    const last = new AbortController();
    events.length = 0;
    await expect(renderMedia({ ...options, outputLocation, frameRange: 0, signal: last.signal,
      onProgress(event) {
        events.push(event);
        if (event.phase === "finalizing") last.abort(new Error("stopped before publication"));
      },
    })).rejects.toThrow("stopped before publication");
    expect(events.map(event => event.phase)).toEqual(["finalizing"]);
    expect((await readFile(outputLocation)).equals(previous)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("native renderMedia rejects incompatible bitrate constraints before evaluating the entry", async () => {
  const base = { ...options, input: "missing.tsx" };
  await expect(renderMedia({ ...base, videoBitrate: "2M", crf: 25 })).rejects.toThrow("cannot be combined with --crf");
  await expect(renderMedia({ ...base, encodingMaxRate: "2M" })).rejects.toThrow("together");
  await expect(renderMedia({ ...base, videoBitrate: "3M", encodingMaxRate: "2M",
    encodingBufferSize: "4M" })).rejects.toThrow("must not exceed");
  await expect(renderMedia({ ...base, codec: "vp9", outputLocation: "unused.webm",
    encodingMaxRate: "2M", encodingBufferSize: "4M" })).rejects.toThrow("require --video-bitrate");
  await expect(renderMedia({ ...base, codec: "vp8", outputLocation: "unused.webm",
    videoBitrate: "500k", crf: 20 })).rejects.toThrow("cannot be combined with --crf");
  await expect(renderMedia({ ...base, codec: "wav", outputLocation: "unused.wav",
    ...({ audioBitrate: "128k" } as object) })).rejects.toThrow("requires compressed audio");
  await expect(renderMedia({ ...base, muted: true, audioBitrate: "128k" })).rejects.toThrow("requires compressed audio");
});

const unsetEncoding = {
  crf: null, videoBitrate: null, encodingMaxRate: null, encodingBufferSize: null,
  audioBitrate: null, metadata: null, gopSize: null, x264Preset: null,
} as const;

test("native renderMedia validates non-null options alongside nullable encoding defaults", async () => {
  const base = { ...options, input: "missing.tsx", ...unsetEncoding };
  await expect(renderMedia({ ...base, crf: 0, videoBitrate: "2M" })).rejects.toThrow("cannot be combined with --crf");
  await expect(renderMedia({ ...base, encodingBufferSize: "4M" })).rejects.toThrow("together");
  await expect(renderMedia({ ...base, audioBitrate: "" })).rejects.toThrow("requires 8k to 512k");
  await expect(renderMedia({ ...base, gopSize: 0 })).rejects.toThrow("requires an integer");
  await expect(renderMedia({ ...base, metadata: { Encoder: "override" } })).rejects.toThrow("reserved");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia writes the same MP4 and WAV with nullable encoding defaults", async () => {
  const { outputLocation: _file, ...memory } = options;
  for (const format of [{ codec: "h264" }, { codec: "wav" }] as const) {
    const original = await renderMedia({ ...memory, ...format });
    const explicit = await renderMedia({ ...memory, ...format, ...unsetEncoding });
    expect(explicit.buffer.equals(original.buffer)).toBe(true);
    expect(explicit.buffer.toString("ascii", format.codec === "h264" ? 4 : 0, format.codec === "h264" ? 8 : 4))
      .toBe(format.codec === "h264" ? "ftyp" : "RIFF");
  }
}, 30_000);

test("native renderMedia rejects invalid or unsupported encoding metadata and GOP", async () => {
  const base = { ...options, input: "missing.tsx" };
  await expect(renderMedia({ ...base, metadata: { Encoder: "override" } })).rejects.toThrow("reserved");
  await expect(renderMedia({ ...base, metadata: { Title: "one", title: "two" } })).rejects.toThrow("duplicate");
  await expect(renderMedia({ ...base, metadata: { title: "bad\0value" } })).rejects.toThrow("without NUL");
  await expect(renderMedia({ ...base, gopSize: 1.5 })).rejects.toThrow("requires an integer");
  await expect(renderMedia({ ...base, codec: "gif", outputLocation: "unused.gif",
    ...({ metadata: {} } as object) })).rejects.toThrow("metadata requires MP4");
  await expect(renderMedia({ ...base, codec: "prores", outputLocation: "unused.mov",
    ...({ gopSize: 5 } as object) })).rejects.toThrow("requires software");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia muxes Unicode metadata and emits requested keyframes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-encoding-"));
  try {
    const outputLocation = join(dir, "tagged.mp4");
    const metadata = { title: "冬の動画 = draft", "rendrix.job": "nightly" };
    const result = await renderMedia({ ...options, outputLocation, metadata,
      gopSize: 1, enforceAudioTrack: true });
    expect(result.probe.format.tags).toMatchObject(metadata);
    expect(result.probe.streams).toHaveLength(2);
    expect(result.probe.streams[1]).toMatchObject({ codec_type: "audio" });
    const ffprobe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
      "-select_streams", "v:0", "-show_frames", "-show_entries", "frame=key_frame", "-of", "json", outputLocation]);
    if (ffprobe.exitCode !== 0) throw new Error(ffprobe.stderr.toString());
    const frames = JSON.parse(ffprobe.stdout.toString()).frames as { key_frame: number }[];
    expect(frames.map(frame => frame.key_frame)).toEqual([1, 1, 1, 1, 1]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("native renderMedia validates codec and sample-rate combinations", async () => {
  const base = { ...options, input: "missing.tsx" };
  await expect(renderMedia({ ...base, codec: "h265", ...({ audioCodec: "mp3" } as object) })).rejects.toThrow("must be aac");
  await expect(renderMedia({ ...base, codec: "vp9", outputLocation: "unused.webm",
    ...({ sampleRate: 44100 } as object) })).rejects.toThrow("44100 Hz requires AAC or MP3");
  await expect(renderMedia({ ...base, codec: "wav", outputLocation: "unused.wav",
    ...({ audioCodec: "aac" } as object) })).rejects.toThrow("use --codec for audio-only");
  await expect(renderMedia({ ...base, sampleRate: 44100, muted: true })).rejects.toThrow("cannot be used with --muted");
  await expect(renderMedia({ ...base, ...({ sampleRate: 96000 } as object) })).rejects.toThrow("requires 44100 or 48000");
});

test("native renderMedia rejects unsupported separate audio destinations", async () => {
  const base = { ...options, input: "missing.tsx" };
  await expect(renderMedia({ ...base, separateAudioTo: "https://example.com/audio.wav" })).rejects.toThrow("local file path");
  await expect(renderMedia({ ...base, separateAudioTo: "track.flac" })).rejects.toThrow("requires a .wav");
  await expect(renderMedia({ ...base, separateAudioTo: "track.wav", muted: true })).rejects.toThrow("requires an unmuted");
  await expect(renderMedia({ ...base, separateAudioTo: "track.wav",
    ...({ audioCodec: "aac" } as object) })).rejects.toThrow("cannot be combined");
  await expect(renderMedia({ ...base, codec: "wav", outputLocation: "unused.wav",
    ...({ separateAudioTo: "track.wav" } as object) })).rejects.toThrow("requires an unmuted");
});

test.skipIf(process.platform !== "linux")("native renderMedia times out stalled MP4/MKV encoders without replacing output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-timeout-"));
  const engine = join(dir, "worker");
  const pidFile = join(dir, "worker.pid");
  try {
    for (const [extension, codec, format] of [["mp4", "h264", "MP4"], ["mkv", "h264-mkv", "Matroska"]] as const) {
      const outputLocation = join(dir, `previous.${extension}`);
        await Bun.write(engine, `#!/bin/sh
  read -r configuration
  printf '%s' staged > "${dir}/previous.$$.partial.${extension}"
  printf '%s' mux > "${dir}/previous.$$.partial.mux.${extension}"
  printf '%s' "$$" > "${pidFile}"
  printf '%s\n' '{"ready":true}'
  read -r frame
  printf '%s\n' '{"frame":0}'
  read -r eof
  exec sleep 90
  `);
      await chmod(engine, 0o755);
      await Bun.write(outputLocation, "previous video");
      const acknowledgements: number[] = [];
      await expect(renderMedia({ ...options, ...(codec === "h264" ? { codec } : { codec }), outputLocation, engine, frameRange: 0, timeoutMs: 500,
        onNativeProgress: ({ completedFrames }) => { acknowledgements.push(completedFrames); } }))
        .rejects.toThrow(`timed out waiting for ${format} finalization after 500 ms`);
      expect(acknowledgements).toEqual([1]);
      const pid = Number((await Bun.file(pidFile).text()).trim());
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await Bun.file(outputLocation).text()).toBe("previous video");
      expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 8000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia selects local props and inclusive frames with zero-based MP4 timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-"));
  try {
    const composition = await selectComposition({ input, id: "Native", remotionEntry: true, inputProps });
    for (const [frameRange, luminance] of [
      [[1, 3], [255, 0, 255]], [2, [0]], [[3, null], [255, 0]], [null, [0, 255, 0, 255, 0]],
      [[[1, 1], [3, null]], [255, 255, 0]], [[[1, 1]], [255]],
    ] as const) {
      const outputLocation = join(dir, "native.mp4");
      const result = await renderMedia({ ...options, composition, outputLocation, frameRange, overwrite: true });
      expect(result.out).toBe(outputLocation);
      expect(result.probe.streams[0]).toMatchObject({ codec_name: "h264", width: 64, height: 48,
        nb_read_frames: String(luminance.length), start_time: "0.000000" });
      const ffmpeg = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", outputLocation,
        "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      if (ffmpeg.exitCode) throw new Error(ffmpeg.stderr.toString());
      expect(ffmpeg.stdout.length).toBe(64 * 48 * 3 * luminance.length);
      expect(luminance.map((_, i) => ffmpeg.stdout[i * 64 * 48 * 3])).toEqual([...luminance]);
      const before = await readFile(outputLocation);
      await expect(renderMedia({ ...options, outputLocation, overwrite: false })).rejects.toThrow();
      expect((await readFile(outputLocation)).equals(before)).toBe(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia applies bitrate and buffer constraints to its H.264 output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-rate-"));
  try {
    const outputLocation = join(dir, "rate.mp4");
    const result = await renderMedia({ ...options, ...unsetEncoding, outputLocation, videoBitrate: "1.5M",
      encodingMaxRate: "2M", encodingBufferSize: "4M" });
    expect(result.probe.streams[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "5" });
    const h264 = (await readFile(outputLocation)).toString("latin1");
    expect(h264).toContain("rc=abr");
    expect(h264).toMatch(/\bbitrate=1500\b/);
    expect(h264).toMatch(/\bvbv_maxrate=2000\b/);
    expect(h264).toMatch(/\bvbv_bufsize=4000\b/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("disjoint renderMedia preserves spans and prefers PCM when requested, including WAV sidecar audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-cuts-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  function run(...args: string[]) {
    const result = Bun.spawnSync([ffmpeg, "-v", "error", ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
  }
  function crossings(pcm: Buffer, offset: number, count: number) {
    let crossings = 0;
    for (let i = offset + 1; i < offset + count; i++) {
      if (pcm.readInt16LE((i - 1) * 2) <= 0 && pcm.readInt16LE(i * 2) > 0) crossings++;
    }
    return crossings;
  }
  try {
    const cutEntry = fileURLToPath(new URL("./fixtures/remotion-scope/render-media-cuts.jsx", import.meta.url));
    const outputLocation = join(dir, "cut.mp4");
    const tones = [440, 1300, 880].flatMap(frequency =>
      ["-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=0.6`]);
    run(...tones, "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
      "-map", "[a]", "-ac", "2", join(dir, "tones.wav"));
    const acknowledgements: number[][] = [];
    const result = await renderMedia({ input: cutEntry, composition: { id: "Cuts" }, codec: "h264",
      outputLocation, publicDir: dir, frameRange: [[2, 5], [12, null]], renderer: "cpu", preferLossless: true, audioCodec: "aac",
      onNativeProgress: ({ completedFrames, totalFrames, compositionFrame }) => {
        acknowledgements.push([completedFrames, totalFrames, compositionFrame]);
      } });
    expect(acknowledgements).toEqual([2, 3, 4, 5, 12, 13, 14, 15, 16, 17].map((frame, index) => [index + 1, 10, frame]));
    expect(result.probe.streams[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "10",
      duration: "1.000000", start_time: "0.000000" });
    expect(result.probe.streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", duration: "1.000000" });
    const pixels = run("-i", outputLocation, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1");
    expect(pixels.length).toBe(10 * 64 * 48 * 3);
    expect(Array.from({length: 10}, (_, i) => pixels[i * 64 * 48 * 3]))
      .toEqual([255, 255, 255, 255, 0, 0, 0, 0, 0, 0]);
    const pcm = run("-i", outputLocation, "-vn", "-ac", "1", "-f", "s16le", "pipe:1");
    for (const [offset, expected] of [[4800, 44], [24000, 88]] as const) {
      expect(Math.abs(crossings(pcm, offset, 4800) - expected)).toBeLessThanOrEqual(1);
    }

    const silentVideo = join(dir, "picture.mp4"), separateAudioTo = join(dir, "sound.wav");
    const split = { input: cutEntry, composition: { id: "Cuts" }, codec: "h264", publicDir: dir,
      frameRange: [[2, 5], [12, null]], renderer: "cpu", separateAudioTo } as const;
    const publication: Array<[string, boolean, boolean]> = [];
    const separated = await renderMedia({ ...split, outputLocation: silentVideo, preferLossless: true,
      onProgress({ phase }) {
        if (phase !== "rendering") publication.push([phase, existsSync(silentVideo), existsSync(separateAudioTo)]);
      },
    });
    expect(publication).toEqual([["finalizing", false, false], ["complete", true, true]]);
    expect(separated.probe.streams.map((stream: { codec_type: string }) => stream.codec_type)).toEqual(["video"]);
    expect(run("-i", silentVideo, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1")).toEqual(pixels);

    const source = run("-i", join(dir, "tones.wav"), "-f", "s16le", "pipe:1");
    const audio = run("-i", separateAudioTo, "-f", "s16le", "pipe:1");
    const stride = 4800 * 4; // Stereo PCM16 bytes per frame at 10 fps.
    expect(audio).toEqual(Buffer.concat([source.subarray(2 * stride, 6 * stride), source.subarray(12 * stride, 18 * stride)]));
    const pcmVideo = join(dir, "embedded-pcm.mp4");
    const embedded = await renderMedia({ input: cutEntry, composition: { id: "Cuts" }, codec: "h264",
      outputLocation: pcmVideo, publicDir: dir, frameRange: [[2, 5], [12, null]], renderer: "cpu", preferLossless: true });
    expect(embedded.probe.streams[1]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "48000", channels: 2, start_time: "0.000000" });
    expect(run("-i", pcmVideo, "-map", "0:a:0", "-f", "s16le", "pipe:1")).toEqual(audio);
    expect(run("-i", pcmVideo, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1")).toEqual(pixels);

    const mkvVideo = join(dir, "picture.mkv"), mkvAudio = join(dir, "mkv.wav");
    const mkvResult = await renderMedia({ ...split, codec: "h264-mkv", outputLocation: mkvVideo, separateAudioTo: mkvAudio });
    expect(mkvResult).toMatchObject({ contentType: "video/x-matroska", buffer: null });
    expect(mkvResult.probe.streams).toHaveLength(1);
    expect(mkvResult.probe.streams[0]).toMatchObject({ codec_name: "h264", codec_type: "video", nb_read_frames: "10" });
    expect(run("-i", mkvVideo, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1")).toEqual(pixels);
    expect(run("-i", mkvAudio, "-f", "s16le", "pipe:1")).toEqual(audio);

    const neverWritten = join(dir, "collision.mp4");
    const before = await readFile(separateAudioTo);
    await expect(renderMedia({ ...split, outputLocation: neverWritten, overwrite: true })).rejects.toThrow();
    expect(await Bun.file(neverWritten).exists()).toBe(false);
    expect(await readFile(separateAudioTo)).toEqual(before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("native renderMedia validates audio-only options", async () => {
  const sound = { ...options, codec: "wav", outputLocation: "unused.wav" } as const;
  await expect(renderMedia({ ...sound, outputLocation: "unused.mp3" })).rejects.toThrow("local .wav");
  await expect(renderMedia({ ...sound, codec: "aac", outputLocation: "unused.wav" })).rejects.toThrow("local .aac or .m4a");
  for (const unsupported of [{ scale: 2 }, { enforceAudioTrack: false }, { crf: 20 }, { pixelFormat: "yuv420p" }]) {
    await expect(renderMedia({ ...sound, ...(unsupported as object) })).rejects.toThrow("does not accept video options");
  }
  await expect(renderMedia({ ...sound, ...({ imageFormat: "png" } as object) })).rejects.toThrow("none for audio-only");
  await expect(renderMedia({ ...options, ...({ imageFormat: "none" } as object) })).rejects.toThrow("none for audio-only");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("audio-only renderMedia cuts the source timeline without a video stream", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-audio-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/render-media-cuts.jsx", import.meta.url));
  const run = (command: string, ...args: string[]) => {
    const result = Bun.spawnSync([command, "-v", "error", ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
  };
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  try {
    const tones = [440, 1300, 880].flatMap(frequency => [
      "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=0.6`,
    ]);
    run(ffmpeg, ...tones, "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
      "-map", "[a]", "-ac", "2", join(dir, "tones.wav"));
    for (const [ext, codec, probeCodec, contentType] of [
      ["wav", "wav", "pcm_s16le", "audio/wav"], ["mp3", "mp3", "mp3", "audio/mpeg"],
      ["aac", "aac", "aac", "audio/aac"], ["M4A", "aac", "aac", "audio/mp4"],
    ] as const) {
      const outputLocation = join(dir, `cut.${ext}`);
      const audioOptions = { input, composition: { id: "Cuts" }, outputLocation, imageFormat: "none",
        publicDir: dir, frameRange: [[2, 5], [12, null]], renderer: "cpu" } as const;
      const result = await renderMedia(codec === "mp3" ? { ...audioOptions, codec, audioBitrate: "64k" }
        : { ...audioOptions, codec });
      expect(result).toMatchObject({ backend: "audio", samples: 48000, buffer: null, contentType });
      const probe = JSON.parse(run(ffprobe, "-show_streams", "-show_format", "-of", "json", outputLocation).toString());
      expect(probe.streams).toHaveLength(1);
      expect(probe.streams[0]).toMatchObject({ codec_type: "audio", codec_name: probeCodec, sample_rate: "48000", channels: 2 });
      expect(probe.format.format_name.split(",")).toContain(ext.toLowerCase());
      if (codec === "mp3") expect(Number(probe.streams[0].bit_rate)).toBe(64000);
      const pcm = run(ffmpeg, "-i", outputLocation, "-map", "0:a:0", "-f", "s16le", "pipe:1");
      const samples = pcm.length / 4;
      if (ext === "wav") expect(samples).toBe(48000);
      else {
        expect(samples).toBeGreaterThanOrEqual(47936);
        expect(samples).toBeLessThan(52096);
      }
      for (const [offset, expected] of [[4800, 44], [28800, 88]] as const) {
        let crossings = 0;
        for (let i = offset + 1; i < offset + 4800; i++) {
          if (pcm.readInt16LE((i - 1) * 4) <= 0 && pcm.readInt16LE(i * 4) > 0) crossings++;
        }
        expect(Math.abs(crossings - expected)).toBeLessThanOrEqual(1);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia muxes selected 44.1 kHz audio codecs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-sample-rate-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/render-media-cuts.jsx", import.meta.url));
  try {
    const generate = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.8", "-ac", "2", join(dir, "tones.wav")]);
    if (generate.exitCode !== 0) throw new Error(generate.stderr.toString());
    const base = { input, composition: { id: "Cuts" }, renderer: "cpu", publicDir: dir,
      frameRange: [[2, 5], [12, null]], sampleRate: 44100 } as const;
    for (const spec of [
      { codec: "h264", audioCodec: "mp3", audioBitrate: "128k", outputLocation: join(dir, "music.mp4") },
      { codec: "prores", audioCodec: "aac", audioBitrate: "128k", outputLocation: join(dir, "music.mov") },
    ] as const) {
      const result = await renderMedia({ ...base, ...spec });
      expect(result.probe.streams).toHaveLength(2);
      expect(result.contentType).toBe(spec.codec === "prores" ? "video/quicktime" : "video/mp4");
      expect(result.probe.streams[0]).toMatchObject({ codec_name: spec.codec, nb_read_frames: "10" });
      expect(result.probe.streams[1]).toMatchObject({ codec_name: spec.audioCodec, sample_rate: "44100", channels: 2 });
      expect(Number(result.probe.streams[1].duration)).toBeCloseTo(1, 1);
    }
    const outputLocation = join(dir, "only.mp3");
    const mix = await renderMedia({ ...base, codec: "mp3", outputLocation, imageFormat: "none" });
    expect(mix).toMatchObject({ backend: "audio", sample_rate: 44100, samples: 44100, channels: 2 });
    const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
      "-show_streams", "-of", "json", outputLocation]);
    if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
    const streams = JSON.parse(probe.stdout.toString()).streams;
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({ codec_type: "audio", codec_name: "mp3", sample_rate: "44100", channels: 2 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("native renderMedia checks WebM options before loading the entry", async () => {
  const input = "not-an-entry.jsx";
  await expect(renderMedia({ ...options, input, codec: "vp8" })).rejects.toThrow("local .webm");
  await expect(renderMedia({ ...options, input, codec: "vp9", outputLocation: "https://example.com/out.webm" })).rejects.toThrow("local .webm");
  await expect(renderMedia({ ...options, input, ...({ pixelFormat: "yuva420p" } as object) })).rejects.toThrow("H.264 supports opaque pixelFormat");
  await expect(renderMedia({ ...options, input, codec: "vp9", outputLocation: "out.webm",
    ...({ pixelFormat: "rgba" } as object) })).rejects.toThrow("yuv420p or yuva420p");
  await expect(renderMedia({ ...options, input, codec: "vp9", outputLocation: "out.webm",
    ...({ x264Preset: "slow" } as object) })).rejects.toThrow("does not accept an x264 preset");
});

for (const [codec, decoder] of [["vp8", "libvpx"], ["vp9", "libvpx-vp9"]] as const) {
  test.skipIf(!process.env.RENDRIX_ENGINE)(`native renderMedia exports ${codec} WebM with selectable alpha`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-webm-"));
    try {
      const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
      for (const transparent of [true, false]) {
        const outputLocation = join(dir, transparent ? "overlay.WEBM" : "opaque.webm");
        const result = await renderMedia({ input, composition: { id: "Overlay" }, codec, outputLocation,
          frameRange: [0, 1], renderer: "cpu", muted: true, pixelFormat: transparent ? "yuva420p" : "yuv420p" });
        expect(result.contentType).toBe("video/webm");
        const [video] = result.probe.streams;
        expect(result.probe.streams).toHaveLength(1);
        expect(video).toMatchObject({ codec_name: codec, width: 48, height: 24, nb_read_frames: "2" });
        const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-c:v", decoder,
          "-i", outputLocation, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
        if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
        expect(decoded.stdout.length).toBe(2 * 48 * 24 * 4);
        const alpha = (frame: number, x: number, y: number) => decoded.stdout[((frame * 24 + y) * 48 + x) * 4 + 3]!;
        for (const frame of [0, 1]) {
          expect(alpha(frame, 40, 6)).toBeGreaterThanOrEqual(252);
          expect(Math.abs(alpha(frame, 6 + frame * 16, 6) - (transparent ? 128 : 255))).toBeLessThanOrEqual(4);
          expect(Math.abs(alpha(frame, 22 - frame * 16, 6) - (transparent ? 0 : 255))).toBeLessThanOrEqual(3);
        }
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000);
}

test("native renderMedia rejects GIF options on video and incompatible GIF destinations", async () => {
  await expect(renderMedia({ ...options, ...({ everyNthFrame: 2 } as object) })).rejects.toThrow("GIF-only");
  await expect(renderMedia({ ...options, codec: "gif" })).rejects.toThrow("local .gif");
  await expect(renderMedia({ ...options, codec: "gif", outputLocation: "x.gif",
    frameRange: [[0, 0], [2, 2]] })).rejects.toThrow("Multiple video frame ranges require MP4, MKV, MOV or WebM");
  await expect(renderMedia({ ...options, codec: "gif", outputLocation: "x.gif",
    numberOfGifLoops: -1 })).rejects.toThrow("0 to 65535");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia exports sampled GIFs with correct holds and loop metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-gif-"));
  try {
    for (const numberOfGifLoops of [0, null, 2] as const) {
      const outputLocation = join(dir, `gif-${numberOfGifLoops}.GIF`);
      const result = await renderMedia({ ...options, codec: "gif", outputLocation, frameRange: [1, null],
        everyNthFrame: 2, numberOfGifLoops });
      expect(result.contentType).toBe("image/gif");
      expect(result.probe.streams).toEqual([{ codec_name: "gif", codec_type: "video", width: 64, height: 48,
        nb_read_frames: "2", duration: "0.4" }]);
      const bytes = await readFile(outputLocation);
      const loops = bytes.indexOf(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0"), 0x03, 0x01]));
      if (numberOfGifLoops === 0) expect(loops).toBe(-1);
      else {
        expect(loops).toBeGreaterThanOrEqual(0);
        expect(bytes.readUInt16LE(loops + 16)).toBe(numberOfGifLoops ?? 0);
      }
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-ignore_loop", "1",
        "-i", outputLocation, "-threads", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(2 * 64 * 48 * 3);
      expect(decoded.stdout[0]).toBe(255);
      expect(decoded.stdout[64 * 48 * 3]).toBe(255);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("native renderMedia rejects inconsistent ProRes profiles and pixel formats", async () => {
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
  const base = { ...options, input, composition: { id: "Overlay" }, codec: "prores", outputLocation: "out.mov" } as const;
  await expect(renderMedia({ ...base, outputLocation: "out.mp4" })).rejects.toThrow("local .mov");
  await expect(renderMedia({ ...base, pixelFormat: "yuva444p10le" })).rejects.toThrow("4444 or 4444-xq");
  await expect(renderMedia({ ...base, proResProfile: "4444", pixelFormat: "yuv422p10le" }))
    .rejects.toThrow("requires pixelFormat yuv444p10le");
  await expect(renderMedia({ ...base, ...({ imageFormat: "jpeg" } as object) })).rejects.toThrow("png for video");
  await expect(renderMedia({ ...options, ...({ proResProfile: "hq" } as object) })).rejects.toThrow("ProRes-only");
  await expect(renderMedia({ ...base, ...({ crf: 18 } as object) })).rejects.toThrow("does not accept CRF");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia emits editable ProRes MOV with decoded alpha and PCM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-prores-"));
  try {
    const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
    const base = { input, composition: { id: "Overlay" }, codec: "prores",
      frameRange: [0, 1], renderer: "cpu", preferLossless: true } as const;
    const outputLocation = join(dir, "alpha.MOV");
    const alpha = await renderMedia({ ...base, outputLocation, imageFormat: "png",
      proResProfile: "4444", pixelFormat: "yuva444p10le", enforceAudioTrack: true });
    expect(alpha.probe.streams[0]).toMatchObject({ codec_name: "prores",
      codec_tag_string: "ap4h", width: 48, height: 24, nb_read_frames: "2", start_time: "0.000000" });
    expect(alpha.probe.streams[1]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "48000", channels: 2 });
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", outputLocation,
      "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    expect(decoded.stdout.length).toBe(2 * 48 * 24 * 4);
    const at = (frame: number, x: number, y: number) => decoded.stdout[((frame * 24 + y) * 48 + x) * 4 + 3]!;
    for (const frame of [0, 1]) {
      expect(at(frame, 46, 20)).toBeLessThanOrEqual(2);
      expect(Math.abs(at(frame, 6 + frame * 16, 6) - 128)).toBeLessThanOrEqual(2);
      expect(at(frame, 40, 6)).toBeGreaterThanOrEqual(253);
    }
    const opaque = await renderMedia({ ...base, outputLocation: join(dir, "opaque.mov") });
    expect(opaque.probe.streams).toHaveLength(1);
    expect(opaque.probe.streams[0]).toMatchObject({ codec_name: "prores", codec_tag_string: "apch",
      pix_fmt: "yuv422p10le", nb_read_frames: "2" });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("native renderMedia validates the H.265 migration scope", async () => {
  const base = { ...options, codec: "h265", input: "not-an-entry.jsx" } as const;
  await expect(renderMedia({ ...base, outputLocation: "out.hevc" })).rejects.toThrow("local .mp4");
  await expect(renderMedia({ ...base, ...{ pixelFormat: "yuva420p" } as object })).rejects.toThrow("opaque pixelFormat");
  await expect(renderMedia({ ...base, ...{ transparent: true } as object })).rejects.toThrow("GIF-only");
  await expect(renderMedia({ ...base, ...{ x264Preset: "slow" } as object })).rejects.toThrow("does not accept an x264 preset");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia writes decodable 8-bit and 10-bit SDR HEVC MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-hevc-"));
  try {
    for (const [bitDepth, pixelFormat] of [[8, undefined], [10, "yuv420p10le"]] as const) {
      const outputLocation = join(dir, `hevc-${bitDepth}.mp4`);
      const result = await renderMedia({ ...options, codec: "h265", outputLocation, pixelFormat,
        scale: 2, frameRange: [[0, 0], [3, 3]], enforceAudioTrack: true, crf: 18, preferLossless: bitDepth === 10 });
      expect(result.encoder).toBe("libx265");
      expect(result.probe.streams[0]).toMatchObject({ codec_name: "hevc", codec_tag_string: "hvc1",
        pix_fmt: pixelFormat ?? "yuv420p", width: 128, height: 96, nb_read_frames: "2", start_time: "0.000000" });
      expect(result.probe.streams[1]).toMatchObject({ codec_name: bitDepth === 10 ? "pcm_s16le" : "aac", sample_rate: "48000", channels: 2 });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
        "-i", outputLocation, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      if (decoded.exitCode) throw new Error(decoded.stderr.toString());
      const bytesPerFrame = 128 * 96 * 3;
      expect(decoded.stdout.length).toBe(bytesPerFrame * 2);
      expect(decoded.stdout[bytesPerFrame / 2]).toBeLessThan(4);
      expect(decoded.stdout[bytesPerFrame * 1.5]).toBeGreaterThan(250);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("media capture format rejects incompatible choices before opening the entry", async () => {
  for (const format of ["jpeg", "webp", "none", null]) {
    await expect(renderMedia({ ...options, input: "missing.jsx", ...({ imageFormat: format } as object) }))
      .rejects.toThrow("png for video");
  }
  for (const [out, format] of [["wrong.mp4", "none"], ["wrong.mp4", "jpeg"], ["wrong.wav", "png"]]) {
    const result = Bun.spawnSync([process.execPath, cli, "render", "missing.jsx", out!, "--image-format", format!]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("png for video or none for audio-only");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("media capture format preserves native pixels, alpha and WAV samples", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-media-capture-"));
  async function invoke(...argv: string[]) {
    const child = Bun.spawn([process.execPath, cli, "render", ...argv, "--renderer", "cpu", "--remotion-entry"], {
      stdout: "ignore", stderr: "pipe",
    });
    const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
  }
  function decode(path: string, format: string, ...decoder: string[]) {
    const result = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
      ...decoder, "-i", path, "-threads", "1", "-f", format,
      ...(format === "rawvideo" ? ["-pix_fmt", "rgba"] : []), "pipe:1"]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
  }
  try {
    const normal = join(dir, "normal.mp4"), png = join(dir, "migration.mp4");
    const { outputLocation: _out, ...opts } = options;
    await renderMedia({ ...opts, outputLocation: normal });
    const { buffer } = await renderMedia({ ...opts, imageFormat: "png" });
    await Bun.write(png, buffer);
    const expected = decode(normal, "rawvideo");
    expect(expected).toHaveLength(5 * 64 * 48 * 4);
    expect(decode(png, "rawvideo").equals(expected)).toBe(true);

    const overlay = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
    const alpha = join(dir, "alpha.webm"), opaque = join(dir, "opaque.webm");
    await invoke(overlay, alpha, "--composition", "Overlay", "--codec", "vp9", "--image-format", "png", "--pixel-format", "yuva420p");
    await invoke(overlay, opaque, "--composition", "Overlay", "--codec", "vp9", "--image-format", "png");
    const transparent = decode(alpha, "rawvideo", "-c:v", "libvpx-vp9");
    expect(transparent).toHaveLength(2 * 48 * 24 * 4);
    expect(transparent[(20 * 48) * 4 + 3]).toBeLessThanOrEqual(3);
    expect(transparent[(6 * 48 + 6) * 4 + 3]!).toBeGreaterThan(100);
    expect(decode(opaque, "rawvideo")[3]).toBe(255);

    const wav = join(dir, "sound.wav");
    await invoke(input, wav, "--composition", "Native", "--codec", "wav", "--image-format", "none");
    const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe",
      "-v", "error", "-show_streams", "-of", "json", wav]);
    if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
    expect(JSON.parse(probe.stdout.toString()).streams)
      .toMatchObject([{ codec_type: "audio", codec_name: "pcm_s16le" }]);
    const baseWav = join(dir, "base.wav");
    await invoke(input, baseWav, "--composition", "Native", "--codec", "wav");
    const baselineAudio = decode(baseWav, "s16le");
    expect(baselineAudio.length).toBeGreaterThan(0);
    expect(decode(wav, "s16le").equals(baselineAudio)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["alpha.webm", "base.wav", "migration.mp4", "normal.mp4", "opaque.webm", "sound.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 40_000);
