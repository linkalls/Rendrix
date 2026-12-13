import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractMp4Captions, listMp4CaptionTracks } from "rendrix/render";
import { parseSrt } from "../packages/rendrix/src/timeline";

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
    await Bun.write(en, "1\n00:00:02,513 --> 00:00:05,000\nAsuka culture\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=96x64:r=10:d=25",
      "-i", en, "-i", ja, "-map", "0:v", "-map", "1:s", "-map", "2:s", "-c:v", "libx264", "-threads:v", "1",
      "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=jpn",
      "-disposition:s:0", "0", "-disposition:s:1", "default", out]);
    const original = await hash(out);
    const tracks = [
      {track:0,codec:"mov_text",language:"eng",isDefault:false},
      {track:1,codec:"mov_text",language:"jpn",isDefault:true},
    ];
    expect(await listMp4CaptionTracks({ input: out })).toEqual(tracks);
    expect(JSON.parse(run(args(out, "--list")))).toEqual({ tracks });
    expect(result(args(out)).stderr.toString()).toContain("multiple subtitle tracks");
    expect(result(args(out, "--track", "2")).stderr.toString()).toContain("no subtitle track 2");
    expect(JSON.parse(run(args(out, "--track", "1", "--format", "json")))).toEqual({ track: tracks[1], cues });
    expect(parseSrt(run(args(out, "--track", "1")))).toEqual(cues);
    expect((await extractMp4Captions({ input: out, track: 0 })).cues)
      .toEqual([{ startMs: 2513, endMs: 5000, text: "Asuka culture" }]);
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
  expect(result(args(input,"--format","vtt")).stderr.toString()).toContain("must be srt or json");
  expect(run(args("--help"))).toContain("Usage: rendrix extract-captions");
});
