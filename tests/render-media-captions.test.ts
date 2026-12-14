import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractMp4Captions, extractMp4Chapters, listMp4CaptionTracks, renderMedia, type RenderMediaOptions, type RenderMediaProgress } from "rendrix/render";

const input = "tests/fixtures/remotion-scope/render-media.jsx";
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const srt = [
  "1", "00:00:00,020 --> 00:00:00,080", "飛鳥文化", "",
  "2", "00:00:00,120 --> 00:00:00,240", "カット区間", "",
  "3", "00:00:00,320 --> 00:00:00,460", "白鳳文化", "",
].join("\n");
const expected = [
  { startMs: 20, endMs: 80, text: "飛鳥文化" }, { startMs: 120, endMs: 260, text: "白鳳文化" },
];

test("renderMedia rejects captioned non-MP4 or incompatible audio requests before opening the entry", async () => {
  const base = { input: "not-read.jsx", composition: { id: "Native" }, codec: "h264",
    captionTrack: { file: "not-read.srt", language: "jpn" } } as const;
  const run = (value: object) => renderMedia({ ...base, ...value } as RenderMediaOptions);
  await expect(run({ codec: "vp9" })).rejects.toThrow("require MP4 video");
  await expect(run({ codec: "h265", outputLocation: "not-created.mkv" })).rejects.toThrow("require MP4 video");
  await expect(run({ codec: "av1", outputLocation: "not-created.webm" })).rejects.toThrow("require MP4 video");
  await expect(run({ audioCodec: "pcm-16" })).rejects.toThrow("AAC audio or no audio");
  await expect(run({ preferLossless: true })).rejects.toThrow("AAC audio or no audio");
  await expect(run({ separateAudioTo: "not-created.wav" })).rejects.toThrow("cannot be combined with separate audio");
  await expect(run({ captionTrack: { file: "not-read.srt", language: "JA" } })).rejects.toThrow("ISO 639-2");
});

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "renderMedia returns a bilingual MP4 buffer and publishes equal cut cues and chapters to file",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-compat-captions-"));
    try {
      const file = join(dir, "日本語.srt"), english = join(dir, "english.srt"), received = join(dir, "from-buffer.mp4"), published = join(dir, "published.mp4");
      await Bun.write(file, srt);
      await Bun.write(english, srt.replace("飛鳥文化", "Asuka culture").replace("白鳳文化", "Hakuho culture"));
      const base = { input, composition: { id: "Native" }, codec: "h264", renderer: "cpu",
        captionTracks: [{ file, language: "jpn" }, { file: english, language: "eng" }],
        frameRange: [[0, 0], [3, 4]], enforceAudioTrack: true, chapters: [
          { startFrame: 0, title: "問題" }, { startFrame: 1, title: "解答" },
        ] } as const satisfies RenderMediaOptions;
      const bufferProgress: RenderMediaProgress[] = [], fileProgress: RenderMediaProgress[] = [];
      const memory = await renderMedia({ ...base, onProgress: event => bufferProgress.push(event) });
      expect(memory.contentType).toBe("video/mp4");
      expect(Buffer.isBuffer(memory.buffer)).toBe(true);
      expect(memory.embeddedCaptions).toBeUndefined();
      expect(memory.embeddedCaptionTracks).toEqual([{ language: "jpn", cueCount: 2 }, { language: "eng", cueCount: 2 }]);
      expect(bufferProgress.map(x => x.phase)).toEqual(["rendering", "rendering", "finalizing", "complete"]);
      await Bun.write(received, memory.buffer);
      const exported = await renderMedia({ ...base, outputLocation: published,
        onProgress: event => {
          expect(existsSync(published)).toBe(event.phase === "complete");
          fileProgress.push(event);
        } });
      expect(exported.buffer).toBeNull();
      expect(exported.embeddedCaptionTracks).toEqual(memory.embeddedCaptionTracks);
      expect(fileProgress.map(x => x.phase)).toEqual(bufferProgress.map(x => x.phase));
      expect((await readFile(published)).equals(memory.buffer)).toBe(true);
      for (const path of [received, published]) {
        expect((await listMp4CaptionTracks({ input: path })).map(track => track.language)).toEqual(["jpn", "eng"]);
        const embedded = await extractMp4Captions({ input: path, track: 0 });
        expect((await extractMp4Captions({ input: path, track: 1 })).cues)
          .toEqual(expected.map((cue, index) => ({ ...cue, text: ["Asuka culture", "Hakuho culture"][index]! })));
        expect(embedded.track).toMatchObject({ codec: "mov_text", language: "jpn" });
        expect(embedded.cues).toEqual(expected);
        expect(await extractMp4Chapters({ input: path })).toEqual([
          { startMs: 0, title: "問題" }, { startMs: 100, title: "解答" },
        ]);
      }
      const failedProgress: RenderMediaProgress[] = [];
      const previous = await readFile(published);
      await Bun.write(english, "1\n00:00:00,120 --> 00:00:00,240\nカット区間\n");
      await expect(renderMedia({ ...base, outputLocation: published, onProgress: event => failedProgress.push(event) }))
        .rejects.toThrow("track 2 (eng)");
      expect(failedProgress).toEqual([]);
      expect(await readFile(published)).toEqual(previous);
      await Bun.write(english, srt);
      await expect(renderMedia({ ...base, outputLocation: published,
        onStart: () => writeFileSync(english, srt + "\n"),
        onProgress: event => failedProgress.push(event),
      })).rejects.toThrow("Caption file changed during rendering");
      expect(failedProgress.at(-1)?.phase).toBe("finalizing");
      expect(failedProgress.some(event => event.phase === "complete")).toBe(false);
      expect(await readFile(published)).toEqual(previous);
      console.log("renderMedia finalized equal bilingual MP4 buffers and files with both clipped cue tracks and chapter clocks");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000,
);

const encoders = process.env.RENDRIX_ENGINE
  ? Bun.spawnSync([ffmpeg, "-v", "error", "-encoders"]).stdout.toString() : "";
for (const [codec, encoder, reported] of [["h265", "libx265", "hevc"], ["av1", "libaom-av1", "av1"]] as const) {
  test.skipIf(!process.env.RENDRIX_ENGINE || !encoders.includes(encoder))(
    "renderMedia embeds captions in " + codec + " MP4 buffers without changing the target codec", async () => {
      const dir = await mkdtemp(join(tmpdir(), "rendrix-compat-caption-codec-"));
      try {
        const file = join(dir, "captions.srt"), saved = join(dir, "verified.mp4");
        await Bun.write(file, srt);
        const result = await renderMedia({ input, composition: { id: "Native" }, codec, renderer: "cpu", muted: true,
          configOverrides: { height: 64 }, frameRange: [[0, 0], [3, 4]],
          captionTrack: { file, language: "jpn" } });
        expect(result.embeddedCaptions).toEqual({ language: "jpn", cueCount: 2 });
        await Bun.write(saved, result.buffer);
        expect((await extractMp4Captions({ input: saved })).cues).toEqual(expected);
        const probe = Bun.spawnSync([ffprobe, "-v", "error", "-select_streams", "v:0",
          "-show_entries", "stream=codec_name", "-of", "default=nw=1:nk=1", saved]);
        expect(probe.exitCode).toBe(0);
        expect(probe.stdout.toString().trim()).toBe(reported);
        console.log("renderMedia retained " + reported + " video with selectable Japanese subtitles");
      } finally { await rm(dir, { recursive: true, force: true }); }
    }, 30_000,
  );
}
