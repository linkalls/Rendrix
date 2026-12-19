import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractMp4Captions, listMp4CaptionTracks } from "rendrix/render";
import { parseSrt, parseWebVtt } from "../packages/rendrix/src/timeline";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const available = Bun.spawnSync([ffmpeg, "-version"]).success && Bun.spawnSync([ffprobe, "-version"]).success;
function result(args: string[]) {
  return Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe", timeout: 20_000 });
}
function run(args: string[]) {
  const r = result(args);
  if (!r.success) throw new Error(r.stderr.toString());
  return r.stdout.toString();
}
const ffmpegOK = available && /\blibx264\b/u.test(run([ffmpeg, "-v", "error", "-encoders"]));
const args = (src: string, ...extra: string[]) => [process.execPath, cli, "extract-captions", src, ...extra];
const time = (ms: number) => new Date(ms).toISOString().slice(11, 23).replace(".", ",");
const hash = async (p: string) => new Bun.CryptoHasher("sha256").update(await Bun.file(p).arrayBuffer()).digest("hex");

test.skipIf(!ffmpegOK)("extracts all 514 Japanese cues at their exact times, choosing a subtitle track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-caption-review-"));
  try {
    const out = join(dir, "文化史 01.mp4"), ja = join(dir, "日本語.srt"), en = join(dir, "English.srt");
    const cues = Array.from({length: 514}, (_, i) => ({
      startMs: 19 + i * 47, endMs: 57 + i * 47,
      text: `${i + 1}｜推古朝（すいこちょう）\n次の語句を答えなさい。`,
    }));
    await Bun.write(ja, cues.map(({startMs,endMs,text},i) => `${i + 1}\n${time(startMs)} --> ${time(endMs)}\n${text}\n\n`).join(""));
    await Bun.write(en, "1\n00:00:02,513 --> 00:00:05,000\nAsuka & Nara\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=96x64:r=10:d=25",
      "-i", en, "-i", ja, "-map", "0:v", "-map", "1:s", "-map", "2:s", "-c:v", "libx264", "-threads:v", "1",
      "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=jpn",
      "-metadata:s:s:0", "handler_name=English Full", "-metadata:s:s:1", "handler_name=日本語・補足",
      "-disposition:s:0", "0", "-disposition:s:1", "default+forced", out]);
    const original = await hash(out);
    const tracks = [
      {track:0,codec:"mov_text",language:"eng",isDefault:false,handlerName:"English Full"},
      {track:1,codec:"mov_text",language:"jpn",isDefault:true,handlerName:"日本語・補足",isForced:true as const},
    ];
    expect(await listMp4CaptionTracks({ input: out })).toEqual(tracks);
    expect(JSON.parse(run(args(out, "--list")))).toEqual({ tracks });
    expect(result(args(out)).stderr.toString()).toContain("multiple subtitle tracks");
    expect(result(args(out, "--track", "2")).stderr.toString()).toContain("no subtitle track 2");
    expect(JSON.parse(run(args(out, "--track", "1", "--format", "json")))).toEqual({ track: tracks[1], cues });
    expect(parseSrt(run(args(out, "--track", "1")))).toEqual(cues);
    expect(parseSrt(run(args(out, "--language", "jpn")))).toEqual(cues);
    expect(JSON.parse(run(args(out, "--language", "ENG", "--format", "json"))).track).toEqual(tracks[0]);
    expect(result(args(out, "--language", "fra")).stderr.toString()).toContain("no subtitle track tagged fra");
    expect(parseWebVtt(run(args(out, "--track", "1", "--format", "vtt")))).toEqual(cues);
    expect(run(args(out, "--track", "0", "--format", "vtt")))
      .toBe("WEBVTT\n\n00:00:02.513 --> 00:00:05.000\nAsuka &amp; Nara\n\n");
    expect((await extractMp4Captions({ input: out, track: 0 })).cues)
      .toEqual([{ startMs: 2513, endMs: 5000, text: "Asuka & Nara" }]);
    expect(await hash(out)).toBe(original);
    expect((await readdir(dir)).sort()).toEqual(["文化史 01.mp4", "日本語.srt", "English.srt"].sort());
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35_000);

test.skipIf(!ffmpegOK)("a captionless video lists no tracks and is not modified", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-captionless-"));
  try {
    const file = join(dir, "no.mp4");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=96x64:r=10:d=1",
      "-c:v", "libx264", "-threads:v", "1", file]);
    expect(JSON.parse(run(args(file, "--list")))).toEqual({ tracks: [] });
    await expect(extractMp4Captions({ input: file })).rejects.toThrow("no selectable subtitle tracks");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 10_000);

test("extract-captions rejects unsafe requests or cancellation before opening the video", async () => {
  const input = join(tmpdir(), "caption-input-not-found.mp4");
  const signal = AbortSignal.abort(new Error("cancel caption read"));
  await expect(extractMp4Captions({input,signal})).rejects.toThrow("cancel caption read");
  await expect(extractMp4Captions({input,track:-1})).rejects.toThrow("zero-based integer");
  await expect(extractMp4Captions({input,timeoutMs:0})).rejects.toThrow("timeoutMs");
  await expect(listMp4CaptionTracks({input:"https://example.com/video.mp4"})).rejects.toThrow("local");
  expect(result(args(input,"--list","--format","json")).stderr.toString()).toContain("--list does not accept");
  expect(result(args(input,"--track","0","--track","1")).stderr.toString()).toContain("Pass --track only once");
  expect(result(args(input,"--format","ass")).stderr.toString()).toContain("must be srt, vtt or json");
  expect(result(args(input,"--list","--language","jpn")).stderr.toString()).toContain("--list does not accept");
  expect(result(args(input,"--track","0","--language","jpn")).stderr.toString()).toContain("cannot be combined");
  expect(result(args(input,"--language","ja")).stderr.toString()).toContain("three-letter MP4 tag");
  expect(run(args("--help"))).toContain("Usage: rendrix extract-captions");
});

test.skipIf(!ffmpegOK)("extracts one chapter with clipped and zero-based cue times, preserving the movie", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chapter-captions-"));
  try {
    const video = join(dir, "story.mp4"), ja = join(dir, "ja.srt"), chapters = join(dir, "chapters.txt");
    const spans = [[0, 722], [831, 1299], [1598, 2041], [2287, 2617], [2860, 3200]] as const;
    await Bun.write(ja, spans.map(([from, to], i) => `${i + 1}\n${time(from)} --> ${time(to)}\n文化史 ${i + 1}\n注釈\n\n`).join(""));
    await Bun.write(chapters, ";FFMETADATA1\n" + [[0, 1001], [1001, 1932], [1932, 2617], [2617, 2860], [2860, 3500]]
      .map(([from, end], i) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${from}\nEND=${end}\ntitle=章 ${i + 1}\n`).join(""));
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=96x64:r=10:d=3.5",
      "-i", ja, "-f", "ffmetadata", "-i", chapters, "-map", "0:v", "-map", "1:s", "-map_chapters", "2",
      "-c:v", "libx264", "-threads:v", "1", "-c:s", "mov_text", video]);
    const original = await hash(video);
    const expected = [
      { startMs: 0, endMs: 298, text: "文化史 2\n注釈" },
      { startMs: 597, endMs: 931, text: "文化史 3\n注釈" },
    ];
    const trimmed = await extractMp4Captions({ input: video, chapter: 2 });
    expect(trimmed.cues).toEqual(expected);
    expect(parseSrt(trimmed.srt)).toEqual(expected);
    expect(JSON.parse(run(args(video, "--chapter", "2", "--format", "json"))).cues).toEqual(expected);
    expect(parseWebVtt(run(args(video, "--chapter", "2", "--format", "vtt")))).toEqual(expected);
    expect(run(args(video, "--chapter", "4"))).toBe("");
    expect(run(args(video, "--chapter", "4", "--format", "vtt"))).toBe("WEBVTT\n\n");
    expect((await extractMp4Captions({ input: video, chapter: 5 })).cues)
      .toEqual([{ startMs: 0, endMs: 340, text: "文化史 5\n注釈" }]);
    expect((await extractMp4Captions({ input: video })).cues.map(cue => [cue.startMs, cue.endMs])).toEqual(spans.map(span => [...span]));
    expect(result(args(video, "--chapter", "6")).stderr.toString()).toContain("no chapter 6");
    expect(result(args(video, "--list", "--chapter", "1")).stderr.toString()).toContain("--list does not accept");
    await expect(extractMp4Captions({ input: video, chapter: 0 })).rejects.toThrow("one-based integer");
    const retake = [
      { startMs: 0, endMs: 199, text: "文化史 2\n注釈" },
      { startMs: 498, endMs: 700, text: "文化史 3\n注釈" },
    ];
    expect(parseSrt(run(args(video, "--at", "1.100", "--until", "1.8")))).toEqual(retake);
    expect(parseWebVtt(run(args(video, "--at", "1.1", "--until", "1.800", "--format", "vtt")))).toEqual(retake);
    expect(JSON.parse(run(args(video, "--at", "1.1", "--until", "1.8", "--format", "json"))).cues).toEqual(retake);
    expect((await extractMp4Captions({ input: video, startMs: 1299, endMs: 1598 })).srt).toBe("");
    expect((await extractMp4Captions({ input: video, startMs: 2860, endMs: 3500 })).cues)
      .toEqual([{ startMs: 0, endMs: 340, text: "文化史 5\n注釈" }]);
    expect(result(args(video, "--at", "1.1")).stderr.toString()).toContain("both");
    expect(result(args(video, "--at", "1.1001", "--until", "1.8")).stderr.toString()).toContain("three decimal");
    expect(result(args(video, "--at", "1.1", "--until", "3.501")).stderr.toString()).toContain("MP4 duration");
    expect(result(args(video, "--at", "1.8", "--until", "1.1")).stderr.toString()).toContain("after start");
    expect(result(args(video, "--chapter", "1", "--at", "0", "--until", "1")).stderr.toString()).toContain("cannot be combined");
    expect(result(args(video, "--list", "--at", "0", "--until", "1")).stderr.toString()).toContain("--list does not accept");
    expect(await hash(video)).toBe(original);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpegOK)("language selection rejects two matching tracks without guessing the default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-caption-language-"));
  try {
    const v = join(dir, "two.mp4"), s = join(dir, "caption.srt");
    await Bun.write(s, "1\n00:00:00,000 --> 00:00:00,500\n日本語\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=96x64:r=10:d=1",
      "-i", s, "-map", "0:v", "-map", "1:s", "-map", "1:s", "-c:v", "libx264", "-threads:v", "1",
      "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn", "-metadata:s:s:1", "language=jpn",
      "-metadata:s:s:0", "handler_name=全文", "-metadata:s:s:1", "handler_name=要点だけ",
      "-disposition:s:0", "default", "-disposition:s:1", "0", v]);
    expect(JSON.parse(run(args(v, "--list"))).tracks).toMatchObject([
      { track: 0, language: "jpn", handlerName: "全文", isDefault: true },
      { track: 1, language: "jpn", handlerName: "要点だけ", isDefault: false },
    ]);
    const r = result(args(v, "--language", "jpn"));
    expect(r.success).toBe(false);
    expect(r.stdout.toString()).toBe("");
    expect(r.stderr.toString()).toContain("multiple subtitle tracks tagged jpn (0, 1)");
    expect(JSON.parse(run(args(v, "--track", "1", "--format", "json"))).track.track).toBe(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 12_000);
