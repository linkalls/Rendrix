import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractMp4Captions, extractMp4Chapters, render } from "rendrix/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = "tests/preview-range-fixture.tsx";
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const srt = [
  "1", "00:00:00,080 --> 00:00:00,244", "飛鳥文化", "",
  "2", "00:00:00,390 --> 00:00:00,900", "カット区間", "",
  "3", "00:00:01,128 --> 00:00:01,285", "白鳳文化", "",
].join("\n");
const trimmed = [
  { startMs: 0, endMs: 144, text: "飛鳥文化" }, { startMs: 228, endMs: 385, text: "白鳳文化" },
];

test("render captions reject unsupported destinations or missing language before loading the project", async () => {
  const run = (args: string[]) => Bun.spawnSync([process.execPath, cli, "render", "not-read.tsx", ...args]);
  const wrong = run(["--out", "not-created.webm", "--captions", "missing.srt", "--embed-captions", "jpn"]);
  expect(wrong.exitCode).toBe(1);
  expect(wrong.stderr.toString()).toContain("require MP4 video");
  expect(run(["--out", "not-created.mp4", "--captions", "missing.srt"]).stderr.toString()).toContain("--embed-captions");
  await expect(render({ input: "not-read.tsx", out: "not-created.mp4", audioCodec: "mp3",
    captionTrack: { file: "missing.srt", language: "jpn" } })).rejects.toThrow("AAC audio or no audio");
  await expect(render({ input: "not-read.tsx", out: "not-created.mp4", metadata: { title: "ignored" },
    captionTrack: { file: "missing.srt", language: "jpn" } })).rejects.toThrow("custom MP4 tags");
});

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "render caption API clips cues and preserves an existing output after invalid subtitle input",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-render-caption-api-"));
    try {
      const out = join(dir, "字幕.mp4"), file = join(dir, "source.srt");
      await Bun.write(file, "1\n00:00:00,390 --> 00:00:00,900\nカット区間\n");
      await Bun.write(out, "existing output");
      const options = { input, out, renderer: "cpu" as const, muted: true,
        frameRanges: [{ startFrame: 1, endFrame: 3 }, { startFrame: 11, endFrame: 13 }],
        captionTrack: { file, language: "jpn" } };
      await expect(render(options)).rejects.toThrow("No captions are inside the retained render frames");
      expect(await Bun.file(out).text()).toBe("existing output");
      await Bun.write(file, srt.replace("飛鳥文化", "<b>飛鳥</b>"));
      await expect(render(options)).rejects.toThrow("plain text");
      expect(await Bun.file(out).text()).toBe("existing output");
      await Bun.write(file, srt);
      await expect(render({ ...options, overwrite: false })).rejects.toThrow("output already exists");
      expect(await Bun.file(out).text()).toBe("existing output");
      const result = await render(options);
      expect(result).toMatchObject({ out, frames: 4, embeddedCaptions: { language: "jpn", cueCount: 2 } });
      expect((await extractMp4Captions({ input: out })).cues).toEqual(trimmed);
      expect((await readdir(dir)).sort()).toEqual(["source.srt", "字幕.mp4"]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000,
);

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "real render CLI exports a captioned, chaptered AAC MP4 on the packed cut clock",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-render-caption-cli-"));
    try {
      const file = join(dir, "source.srt"), tone = join(dir, "tone.wav"), chapterFile = join(dir, "chapters.json"),
        base = join(dir, "base.mp4"), out = join(dir, "完成.mp4");
      await Bun.write(file, srt);
      await Bun.write(chapterFile, JSON.stringify([{ startFrame: 0, title: "問題" }, { startFrame: 2, title: "解答" }]));
      const wav = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2",
        "-ac", "2", "-c:a", "pcm_s16le", tone]);
      expect(wav.exitCode).toBe(0);
      const common = [process.execPath, cli, "render", input, "--renderer", "cpu", "--frames", "1-2,11-12",
        "--audio-wav", tone, "--chapters", chapterFile];
      function run(args: string[]) {
        const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 20_000 });
        if (!r.success) throw new Error(r.stderr.toString());
        return r.stdout.toString();
      }
      run([...common, "--out", base]);
      const result = JSON.parse(run([...common, "--out", out, "--captions", file, "--embed-captions", "jpn"]));
      expect(result).toMatchObject({ out, frames: 4, embeddedCaptions: { language: "jpn", cueCount: 2 } });
      const embedded = await extractMp4Captions({ input: out });
      expect(embedded.track).toMatchObject({ codec: "mov_text", language: "jpn" });
      expect(embedded.cues).toEqual(trimmed);
      expect(await extractMp4Chapters({ input: out })).toEqual([
        { startMs: 0, title: "問題" }, { startMs: 200, title: "解答" },
      ]);
      const packets = (f: string, select: string) => run([ffprobe, "-v", "error", "-select_streams", select, "-show_packets",
        "-show_data_hash", "sha256", "-show_entries",
        "packet=pts,dts,duration,data_hash:packet_side_data=skip_samples,discard_padding", "-of", "compact=p=0", f]);
      for (const select of ["v:0", "a:0"]) {
        const actual = packets(out, select);
        expect(actual).not.toBe("");
        expect(actual).toBe(packets(base, select));
      }
      console.log("Native render published packed Japanese subtitle cues and chapters with identical H.264/AAC packets");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 45_000,
);
