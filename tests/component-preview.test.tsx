import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "rendrix";
import { withComponentPreview } from "rendrix/player";

function Scene({ color }: { color: string }) {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  return <AbsoluteFill style={{ background: width !== 32 || height !== 32 ? "lime" : (frame === 0 ? color : "blue") }} />;
}

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player host renders input props and frame hooks to a scoped MP4", async () => {
  let src = "";
  await withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
  }, async ({ url, playerProps }) => {
    src = playerProps.src;
    expect(playerProps).toEqual({
      src: new URL("preview.mp4", url).href, compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
    });
    const response = await fetch(src);
    expect(response.headers.get("Content-Type")).toBe("video/mp4");
    const decoded = Bun.spawn([
      process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
      "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { stdin: response, stdout: "pipe", stderr: "inherit" });
    const bytes = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
    expect(await decoded.exited).toBe(0);
    const stride = 32 * 32 * 3;
    expect(bytes.length).toBe(stride * 3);
    expect(bytes[0]).toBeGreaterThan(235);
    expect(bytes[2]).toBeLessThan(20);
    expect(bytes[stride]).toBeLessThan(20);
    expect(bytes[stride + 2]).toBeGreaterThan(235);
  });
  await expect(fetch(src)).rejects.toThrow();
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player can scale the MP4 but keeps layout size and the original clock", async () => {
  await withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3, startFrame: 1, endFrame: 2, scale: 0.5,
  }, async ({ playerProps, frameMap }) => {
    expect(playerProps).toMatchObject({ durationInFrames: 1, compositionWidth: 32, compositionHeight: 32 });
    expect(frameMap.toPackedFrame(1)).toBe(0);
    expect(frameMap.toSourceFrame(0)).toBe(1);
    expect(frameMap.toPackedFrame(0)).toBeUndefined();
    const response = await fetch(playerProps.src);
    const decoded = Bun.spawn([
      process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
      "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { stdin: response, stdout: "pipe", stderr: "inherit" });
    const bytes = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
    expect(await decoded.exited).toBe(0);
    expect(bytes.length).toBe(16 * 16 * 3);
    expect(bytes[0]).toBeLessThan(20);
    expect(bytes[2]).toBeGreaterThan(235);
  });
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("component preview saves the original source frame as a native PNG", async () => {
  let lastUrl: URL | undefined;
  await withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 5, scale: 0.5,
    frameRanges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 4, endFrame: 5 }],
  }, async ({ url }) => {
    expect(await fetch(url).then(r => r.text())).toContain("Save source frame PNG");
    expect(await fetch(new URL("source-frame/1.png", url)).then(r => r.status)).toBe(400);
    lastUrl = new URL("source-frame/4.png", url);
    const sample = async (frameUrl: URL) => {
      const response = await fetch(frameUrl);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      const bytes = new Uint8Array(await response.arrayBuffer());
      const header = new DataView(bytes.buffer);
      expect(header.getUint32(0)).toBe(0x89504e47);
      expect(header.getUint32(16)).toBe(16);
      expect(header.getUint32(20)).toBe(16);
      const decoded = Bun.spawn([
        process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
      ], { stdin: bytes, stdout: "pipe", stderr: "inherit" });
      const raw = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
      expect(await decoded.exited).toBe(0);
      expect(raw.length).toBe(16 * 16 * 3);
      return Array.from(raw.subarray(0, 3));
    };
    expect(await sample(new URL("source-frame/0.png", url))).toEqual([255, 0, 0]);
    expect(await sample(lastUrl)).toEqual([0, 0, 255]);
  });
  await expect(fetch(lastUrl!)).rejects.toThrow();
}, 30_000);

test("component Player rejects non-local captions before starting a render", async () => {
  await expect(withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
    captionsFile: "https://example.invalid/captions.srt",
  }, async () => { throw new Error("unexpected preview"); })).rejects.toThrow("require a local file path");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player serves trimmed Japanese captions on the native MP4 clock", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-captions-"));
  const captionsFile = join(scratch, "ja.srt");
  let sidecar = "";
  try {
    await Bun.write(captionsFile, [
      "1", "00:00:00,000 --> 00:00:00,020", "範囲外", "",
      "2", "00:00:00,025 --> 00:00:00,050", "平安時代 <字>", "",
      "3", "00:00:00,079 --> 00:00:00,250", "次の解答", "",
    ].join("\n"));
    await withComponentPreview({
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
      compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 5,
      startFrame: 1, endFrame: 4, captionsFile,
    }, async ({ url, playerProps }) => {
      sidecar = playerProps.captionTrack!.src;
      expect(sidecar).toBe(new URL("captions.vtt", url).href);
      expect(playerProps.durationInFrames).toBe(3);
      const response = await fetch(sidecar);
      expect(response.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
      const vtt = await response.text();
      expect(vtt).not.toContain("範囲外");
      expect(vtt).toContain("00:00:00.000 --> 00:00:00.017\n平安時代 &lt;字&gt;");
      expect(vtt).toContain("00:00:00.046 --> 00:00:00.100\n次の解答");
      const head = await fetch(sidecar, { method: "HEAD" });
      expect(head.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
      expect(await head.text()).toBe("");
      expect(await fetch(sidecar, { method: "POST" }).then(r => r.status)).toBe(404);
      const mp4 = await fetch(playerProps.src);
      expect(mp4.headers.get("Content-Type")).toBe("video/mp4");
      expect((await mp4.arrayBuffer()).byteLength).toBeGreaterThan(500);
    });
    await expect(fetch(sidecar)).rejects.toThrow();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test("component Player validates the caption list before rendering", async () => {
  const options = {
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu" as const,
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
  };
  const unused = async () => { throw new Error("unexpected preview"); };
  await expect(withComponentPreview({ ...options, captionsFiles: [] }, unused)).rejects.toThrow("1–16");
  await expect(withComponentPreview({
    ...options, captionsFile: "ja.srt", captionsFiles: [{ file: "en.vtt" }],
  }, unused)).rejects.toThrow("not both");
  await expect(withComponentPreview({
    ...options, captionsFiles: [{ file: "ja.srt", default: true }, { file: "en.vtt", default: true }],
  }, unused)).rejects.toThrow("one default");
  await expect(withComponentPreview({
    ...options, captionsFiles: [{ file: "https://example.invalid/en.vtt" }],
  }, unused)).rejects.toThrow("require a local file path");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player serves Japanese and English on one trimmed native preview", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-subtitles-"));
  const japanese = join(scratch, "ja.srt"), english = join(scratch, "en.vtt");
  const sidecars: string[] = [];
  try {
    await Bun.write(japanese, "1\n00:00:00,020 --> 00:00:00,051\n平安時代\n");
    await Bun.write(english, "WEBVTT\n\n00:00:00.070 --> 00:00:00.167\nHeian period\n");
    const options = {
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu" as const,
      compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 5,
      startFrame: 1, endFrame: 4,
    };
    await withComponentPreview({
      ...options, captionsFiles: [{ file: japanese, label: "日本語", language: "ja" },
        { file: english, language: "en", default: true }],
    }, async ({ url, playerProps }) => {
      expect(playerProps.durationInFrames).toBe(3);
      expect(playerProps.captionTrack).toBeUndefined();
      expect(playerProps.captionTracks).toEqual([
        { src: new URL("subtitle/0.vtt", url).href, label: "日本語", language: "ja" },
        { src: new URL("subtitle/1.vtt", url).href, label: "en", language: "en", default: true },
      ]);
      sidecars.push(...playerProps.captionTracks!.map(track => track.src));
      const [ja, en] = await Promise.all(sidecars.map(src => fetch(src).then(res => res.text())));
      expect(ja).toContain("00:00:00.000 --> 00:00:00.018\n平安時代");
      expect(ja).not.toContain("Heian period");
      expect(en).toContain("00:00:00.037 --> 00:00:00.100\nHeian period");
      expect(en).not.toContain("平安時代");
      const head = await fetch(sidecars[1]!, { method: "HEAD" });
      expect(head.headers.get("Content-Type")).toBe("text/vtt; charset=utf-8");
      expect(await head.text()).toBe("");
      expect(await fetch(new URL("subtitle/2.vtt", url)).then(res => res.status)).toBe(404);
      expect(await fetch(playerProps.src).then(res => res.headers.get("Content-Type"))).toBe("video/mp4");
    });
    for (const src of sidecars) await expect(fetch(src)).rejects.toThrow();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test("component Player rejects overlapping or ambiguous source ranges before rendering", async () => {
  const options = {
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu" as const,
    compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 8,
  };
  const unused = async () => { throw new Error("unexpected preview"); };
  await expect(withComponentPreview({
    ...options, frameRanges: [{ startFrame: 0, endFrame: 4 }, { startFrame: 3 }],
  }, unused)).rejects.toThrow("must not overlap");
  await expect(withComponentPreview({
    ...options, startFrame: 1, frameRanges: [{ startFrame: 3 }],
  }, unused)).rejects.toThrow("not both");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player packs disjoint CPU frames and both source-clock subtitles", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-ranges-"));
  const ja = join(scratch, "ja.srt"), en = join(scratch, "en.vtt");
  const saved = join(scratch, "review.mp4");
  let servedHex: string | undefined;
  const progress: string[] = [];
  try {
    await Bun.write(ja, [
      "1", "00:00:00,000 --> 00:00:00,040", "前", "",
      "2", "00:00:00,041 --> 00:00:00,119", "省く", "",
      "3", "00:00:00,120 --> 00:00:00,160", "後", "",
    ].join("\n"));
    await Bun.write(en, "WEBVTT\n\n00:00:00.110 --> 00:00:00.150\nAfter\n");
    await withComponentPreview({
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
      compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 4,
      frameRanges: [{ startFrame: 3 }, { startFrame: 0, endFrame: 1 }], saveMp4: saved, initialSourceFrame: 3,
      onStart: ({ frameCount }) => { progress.push("start:" + frameCount); },
      onProgress: ({ completedFrames, totalFrames, compositionFrame }) => {
        progress.push(completedFrames + "/" + totalFrames + ":" + compositionFrame);
      },
      captionsFiles: [{ file: ja, language: "ja" }, { file: en, language: "en" }],
      sourceChapters: [{ startFrame: 0, title: "導入" }, { startFrame: 1, title: "省略章" },
        { startFrame: 2, title: "まとめ" }],
    }, async ({ url, playerProps, chapters, frameMap }) => {
      expect(playerProps.durationInFrames).toBe(2);
      expect(playerProps.initialFrame).toBe(1);
      expect([0, 1, 2, 3, 4].map(frameMap.toPackedFrame)).toEqual([0, undefined, undefined, 1, undefined]);
      expect([-1, 0, 1, 2].map(frameMap.toSourceFrame)).toEqual([undefined, 0, 3, undefined]);
      expect(frameMap.toPackedFrame(0.5)).toBeUndefined();
      expect(frameMap.toSourceFrame(Number.NaN)).toBeUndefined();
      expect(Object.isFrozen(frameMap)).toBe(true);
      expect(progress).toEqual(["start:2", "1/2:0", "2/2:3"]);
      expect(chapters).toEqual([{ startFrame: 0, title: "導入" }, { startFrame: 1, title: "まとめ" }]);
      const page = await fetch(url).then(response => response.text());
      expect(page).toContain("まとめ");
      expect(page).toContain("const initial = 3;");
      expect(page).not.toContain("省略章");
      servedHex = Buffer.from(await (await fetch(playerProps.src)).arrayBuffer()).toString("hex");
      expect((await readFile(saved)).toString("hex")).toBe(servedHex);
      const probe = Bun.spawn([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
        "-show_chapters", "-of", "json", saved], { stdout: "pipe", stderr: "inherit" });
      const metadata = await new Response(probe.stdout).json() as { chapters: { start_time: string; end_time: string; tags: { title: string } }[] };
      expect(await probe.exited).toBe(0);
      expect(metadata.chapters.map(ch => [ch.tags.title, Number(ch.start_time), Number(ch.end_time)])).toEqual([
        ["導入", 0, 0.04], ["まとめ", 0.04, 0.08],
      ]);
      const [japanese, english] = await Promise.all(playerProps.captionTracks!.map(track =>
        fetch(track.src).then(response => response.text())));
      expect(japanese).toContain("00:00:00.000 --> 00:00:00.040\n前");
      expect(japanese).toContain("00:00:00.040 --> 00:00:00.080\n後");
      expect(japanese).not.toContain("省く");
      expect(english).toContain("00:00:00.040 --> 00:00:00.070\nAfter");
      const response = await fetch(playerProps.src);
      const decoded = Bun.spawn([
        process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
        "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
      ], { stdin: response, stdout: "pipe", stderr: "inherit" });
      const bytes = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
      expect(await decoded.exited).toBe(0);
      const stride = 32 * 32 * 3;
      expect(bytes.length).toBe(stride * 2);
      expect(bytes[0]).toBeGreaterThan(235);
      expect(bytes[stride + 2]).toBeGreaterThan(235);
    });
    expect((await readFile(saved)).toString("hex")).toBe(servedHex!);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test("component preview refuses existing output and ambiguous caption embedding before rendering", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-no-overwrite-"));
  const saveMp4 = join(scratch, "keep.mp4");
  try {
    await Bun.write(saveMp4, "original");
    const opts = { input: import.meta.path, component: Scene, inputProps: { color: "red" },
      renderer: "cpu" as const, compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 4 };
    const unused = async () => { throw new Error("unexpected preview"); };
    await expect(withComponentPreview({ ...opts, saveMp4 }, unused)).rejects.toThrow("already exists");
    expect(await Bun.file(saveMp4).text()).toBe("original");
    const captionsFiles = [{ file: "ja.srt", language: "ja", embedLanguage: "jpn" }];
    await expect(withComponentPreview({ ...opts, captionsFiles }, unused)).rejects.toThrow("requires saveMp4");
    await expect(withComponentPreview({ ...opts, saveMp4: join(scratch, "new.mp4"),
      captionsFiles: [{ ...captionsFiles[0]!, embedLanguage: "ja" }] }, unused)).rejects.toThrow("ISO 639-2");
    await expect(withComponentPreview({ ...opts, embedCaptionsLanguage: "jpn", captionsFile: "ja.srt" },
      unused)).rejects.toThrow("requires saveMp4");
    await expect(withComponentPreview({ ...opts, saveMp4, embedCaptionsLanguage: "ja", captionsFile: "ja.srt" },
      unused)).rejects.toThrow("ISO 639-2");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("component preview embeds a selectable retimed caption in the saved MP4", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-mux-"));
  const captionsFile = join(scratch, "ja.srt"), saveMp4 = join(scratch, "review.mp4");
  try {
    await Bun.write(captionsFile, "1\n00:00:00,000 --> 00:00:00,040\n省略\n\n2\n00:00:00,080 --> 00:00:00,160\n明治\n");
    await withComponentPreview({
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
      compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 4, startFrame: 2,
      sourceChapters: [{ startFrame: 0, title: "導入" }, { startFrame: 2, title: "明治" }],
      captionsFile, saveMp4, embedCaptionsLanguage: "jpn",
    }, async ({ playerProps, chapters }) => {
      expect(chapters).toEqual([{ startFrame: 0, title: "明治" }]);
      expect((await readFile(saveMp4)).toString("hex"))
        .toBe(Buffer.from(await (await fetch(playerProps.src)).arrayBuffer()).toString("hex"));
    });
    const probe = Bun.spawn([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
      "-select_streams", "s:0", "-show_entries", "stream=codec_name:stream_tags=language", "-of", "json", saveMp4],
      { stdout: "pipe", stderr: "inherit" });
    const result = await new Response(probe.stdout).json();
    expect(await probe.exited).toBe(0);
    expect(result).toMatchObject({ streams: [{ codec_name: "mov_text", tags: { language: "jpn" } }] });
    const decode = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", saveMp4,
      "-map", "0:s:0", "-f", "srt", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const srt = (await new Response(decode.stdout).text()).replaceAll("\r\n", "\n");
    expect(await decode.exited).toBe(0);
    expect(srt).toContain("00:00:00,000 --> 00:00:00,080\n明治");
    expect(srt).not.toContain("省略");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("component preview embeds selected parallel tracks in one packed MP4", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-multimux-"));
  const ja = join(scratch, "ja.srt"), en = join(scratch, "en.vtt"), saveMp4 = join(scratch, "review.mp4");
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  try {
    await Bun.write(ja, "1\n00:00:00,000 --> 00:00:00,040\n前\n\n2\n00:00:00,120 --> 00:00:00,160\n後\n");
    await Bun.write(en, "WEBVTT\n\n00:00:00.040 --> 00:00:00.120\nomitted\n\n00:00:00.120 --> 00:00:00.160\nend\n");
    await withComponentPreview({
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
      compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 4,
      frameRanges: [{ startFrame: 0, endFrame: 1 }, { startFrame: 3 }], saveMp4,
      sourceChapters: [{ startFrame: 0, title: "Intro" }, { startFrame: 3, title: "End" }],
      captionsFiles: [
        { file: ja, language: "ja", embedLanguage: "jpn" },
        { file: en, language: "en", embedLanguage: "eng" },
        { file: en, label: "Browser only", default: true },
      ],
    }, async ({ playerProps, chapters }) => {
      expect(chapters).toEqual([{ startFrame: 0, title: "Intro" }, { startFrame: 1, title: "End" }]);
      expect(playerProps.captionTracks?.map(track => track.label)).toEqual(["ja", "en", "Browser only"]);
      expect((await readFile(saveMp4)).toString("hex"))
        .toBe(Buffer.from(await (await fetch(playerProps.src)).arrayBuffer()).toString("hex"));
    });
    const probe = Bun.spawn([ffprobe, "-v", "error", "-select_streams", "s", "-show_chapters",
      "-show_entries", "stream=codec_name:stream_tags=language:chapter=start_time,end_time:chapter_tags=title",
      "-of", "json", saveMp4], { stdout: "pipe", stderr: "inherit" });
    const result = await new Response(probe.stdout).json();
    expect(await probe.exited).toBe(0);
    expect(result).toMatchObject({
      streams: [{ codec_name: "mov_text", tags: { language: "jpn" } }, { codec_name: "mov_text", tags: { language: "eng" } }],
      chapters: [{ start_time: "0.000000", end_time: "0.040000", tags: { title: "Intro" } },
        { start_time: "0.040000", end_time: "0.080000", tags: { title: "End" } }],
    });
    expect((result as { streams: unknown[] }).streams).toHaveLength(2);
    for (const [index, cue] of ["後", "end"].entries()) {
      const decode = Bun.spawn([ffmpeg, "-v", "error", "-i", saveMp4, "-map", "0:s:" + index, "-f", "srt", "pipe:1"],
        { stdout: "pipe", stderr: "inherit" });
      const srt = (await new Response(decode.stdout).text()).replaceAll("\r\n", "\n");
      expect(await decode.exited).toBe(0);
      expect(srt).toContain("00:00:00,040 --> 00:00:00,080\n" + cue);
      expect(srt).not.toContain("omitted");
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("component preview packs offset narration on the same source clock as video", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-narration-"));
  const wav = join(scratch, "narration.wav"), saveMp4 = join(scratch, "review.mp4");
  const rate = 48_000, samples = 13 * rate / 25;
  try {
    const pcm = Buffer.alloc(44 + samples * 2);
    pcm.write("RIFF"); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write("WAVEfmt ", 8);
    pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
    pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * 2, 28);
    pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34);
    pcm.write("data", 36); pcm.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) {
      const frequency = i < 4 * rate / 25 ? 440 : i < 9 * rate / 25 ? 1_000 : 660;
      pcm.writeInt16LE(Math.round(12_000 * Math.sin(2 * Math.PI * frequency * i / rate)), 44 + i * 2);
    }
    await Bun.write(wav, pcm);
    const options = {
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu" as const,
      compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 20,
      frameRanges: [{ startFrame: 3, endFrame: 7 }, { startFrame: 12, endFrame: 16 }], saveMp4,
      sourceNarration: { id: "Lesson", wav, startFrame: 3 },
    };
    await expect(withComponentPreview({ ...options, audioWav: wav }, async () => {}))
      .rejects.toThrow("cannot be combined with other external audio inputs");
    await withComponentPreview(options, async ({ playerProps }) => {
      expect(playerProps.durationInFrames).toBe(8);
      expect((await readFile(saveMp4)).toString("hex"))
        .toBe(Buffer.from(await (await fetch(playerProps.src)).arrayBuffer()).toString("hex"));
    });
    const child = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", saveMp4,
      "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "s16le", "pipe:1"],
      { stdout: "pipe", stderr: "inherit" });
    const output = Buffer.from(await new Response(child.stdout).arrayBuffer());
    expect(await child.exited).toBe(0);
    expect(output.length / 2).toBeGreaterThanOrEqual(8 * rate / 25);
    // Measure well inside each kept span, away from the AAC boundary.
    const peak = (start: number, frequency: number) => {
      let sin = 0, cos = 0;
      for (let i = 0; i < rate / 10; i++) {
        const sample = output.readInt16LE((i + Math.round(start * rate)) * 2);
        sin += sample * Math.sin(2 * Math.PI * frequency * i / rate);
        cos += sample * Math.cos(2 * Math.PI * frequency * i / rate);
      }
      return Math.hypot(sin, cos) / (rate / 10);
    };
    expect(peak(0.03, 440)).toBeGreaterThan(2_000);
    expect(peak(0.19, 660)).toBeGreaterThan(2_000);
    for (const start of [0.03, 0.19]) expect(peak(start, 1_000)).toBeLessThan(500);
    expect(peak(0.03, 660)).toBeLessThan(500);
    expect(peak(0.19, 440)).toBeLessThan(500);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);

test("component preview rejects omitted or invalid initial source frames before rendering", async () => {
  const options = {
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu" as const,
    compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 8,
    frameRanges: [{ startFrame: 1, endFrame: 3 }, { startFrame: 5, endFrame: 7 }],
  };
  for (const initialSourceFrame of [0, 3, 4, 7, 5.5, NaN]) {
    await expect(withComponentPreview({ ...options, initialSourceFrame }, async () => {
      throw new Error("unexpected preview");
    })).rejects.toThrow("Initial source frame must be a retained integer frame");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("cancelling component preview from progress does not publish an MP4", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-component-progress-"));
  const saveMp4 = join(scratch, "cancelled.mp4");
  const cancel = new AbortController();
  const frames: number[] = [];
  try {
    await expect(withComponentPreview({
      input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
      compositionWidth: 32, compositionHeight: 32, fps: 25, durationInFrames: 5,
      signal: cancel.signal, saveMp4,
      onProgress: ({ compositionFrame }) => {
        frames.push(compositionFrame);
        cancel.abort(new Error("Review cancelled by host"));
      },
    }, async () => { throw new Error("unexpected preview"); })).rejects.toThrow("Review cancelled by host");
    expect(frames).toEqual([0]);
    expect(await Bun.file(saveMp4).exists()).toBe(false);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 30_000);
