import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addMp4Captions, addMp4CaptionTracks, extractMp4Captions, listMp4CaptionTracks } from "rendrix/render";
import { parseSrt } from "../packages/rendrix/src/timeline";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const available = Bun.spawnSync([ffmpeg, "-version"]).success && Bun.spawnSync([ffprobe, "-version"]).success;
function result(args: string[]) {
  return Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe", timeout: 15_000 });
}
function run(args: string[]) {
  const p = result(args);
  if (!p.success) throw new Error(args[0] + ": " + p.stderr.toString());
  return p.stdout.toString();
}
const encoders = available ? run([ffmpeg, "-v", "error", "-encoders"]) : "";
function packets(path: string, stream: string) {
  return run([ffprobe, "-v", "error", "-select_streams", stream, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding",
    "-of", "compact=p=0:nk=0", path]);
}
function inspect(path: string) {
  return JSON.parse(run([ffprobe, "-v", "error", "-show_entries",
    "stream=codec_name,codec_type:stream_tags=language:format=duration:format_tags=title:chapter=start_time,end_time:chapter_tags=title",
    "-of", "json", path]));
}
function captions(path: string) {
  return parseSrt(run([ffmpeg, "-v", "error", "-i", path, "-map", "0:s:0", "-c:s", "srt", "-f", "srt", "pipe:1"]));
}

test.skipIf(!/\blibx264\b/u.test(encoders))("CLI adds timed Japanese subtitles and preserves VFR, AAC and chapters", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mp4-captions-"));
  try {
    const input = join(dir, "元 video.mp4"), output = join(dir, "字幕版.mp4"), vtt = join(dir, "日本語.vtt");
    const metadata = join(dir, "chapters.txt");
    await Bun.write(metadata, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=837\ntitle=問題\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=837\nEND=2000\ntitle=答え\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=30:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "ffmetadata", "-i", metadata,
      "-map", "0:v", "-map", "1:a", "-map_chapters", "2", "-metadata", "title=復習",
      "-vf", "select='not(eq(mod(n,7),3))'", "-fps_mode", "vfr", "-c:v", "libx264", "-threads:v", "2",
      "-c:a", "aac", input]);
    const original = await Bun.file(input).bytes();
    const source = inspect(input);
    const wanted = [
      { startMs: 170, endMs: 837, text: "推古朝の文化\n答えを考える。" },
      { startMs: 837, endMs: 1183, text: "飛鳥文化 & 白鳳文化" },
      { startMs: 1531, endMs: 2000, text: "飛鳥寺" },
    ];
    await Bun.write(vtt, "\uFEFFWEBVTT\r\n\r\n00:00.170 --> 00:00.837\r\n推古朝の文化\r\n答えを考える。\r\n\r\n" +
      "00:00.837 --> 00:01.183\r\n飛鳥文化 & 白鳳文化\r\n\r\n00:01.531 --> 00:02.000\r\n飛鳥寺\r\n");
    const args = [process.execPath, cli, "add-captions", input, "--captions", vtt, "--language", "jpn", "--out", output];
    expect(JSON.parse(run(args))).toMatchObject({ chapterCount: 2, captionCount: 3, durationSeconds: 2, videoPackets: 51 });
    const patched = inspect(output);
    expect(patched.format).toEqual(source.format);
    expect(patched.chapters).toEqual(source.chapters);
    expect(patched.streams.filter((stream: { codec_type: string }) => stream.codec_type === "subtitle")).toEqual([
      { codec_name: "mov_text", codec_type: "subtitle", tags: { language: "jpn" } },
    ]);
    expect(packets(output, "v:0")).toBe(packets(input, "v:0"));
    expect(packets(output, "a:0")).toBe(packets(input, "a:0"));
    expect(packets(output, "a:0")).toContain("skip_samples=1024");
    expect(captions(output)).toEqual(wanted);
    expect((await extractMp4Captions({input: output})).cues).toEqual(wanted);
    expect(await Bun.file(input).bytes()).toEqual(original);
    expect(result(args).stderr.toString()).toContain("Output already exists");
    const outputBefore = await Bun.file(output).bytes();
    const overlap = join(dir, "bad.srt");
    await Bun.write(overlap, "1\n00:00:00,000 --> 00:00:01,000\n一\n\n2\n00:00:00,999 --> 00:00:01,500\n二\n");
    await expect(addMp4Captions({ input, outputLocation: output, captionsFile: overlap, force: true })).rejects.toThrow("must not overlap");
    expect(await Bun.file(output).bytes()).toEqual(outputBefore);
    await expect(addMp4Captions({ input: output, outputLocation: join(dir, "extra.mp4"), captionsFile: vtt })).rejects.toThrow("no other media tracks");
    const english = join(dir, "English.srt"), bilingual = join(dir, "日英字幕.mp4");
    const englishCues = [
      { startMs: 120, endMs: 970, text: "Think before looking at the answer." },
      { startMs: 1037, endMs: 1792, text: "Asuka culture" },
    ];
    await Bun.write(english, "1\n00:00:00,120 --> 00:00:00,970\nThink before looking at the answer.\n\n" +
      "2\n00:00:01,037 --> 00:00:01,792\nAsuka culture\n");
    const jp = (await listMp4CaptionTracks({ input: output }))[0]!;
    expect(JSON.parse(run([process.execPath, cli, "add-captions", output, "--captions", english,
      "--language", "eng", "--append", "--out", bilingual])))
      .toMatchObject({ chapterCount: 2, captionCount: 2, durationSeconds: 2, videoPackets: 51 });
    const bilingualTracks = await listMp4CaptionTracks({ input: bilingual });
    expect(bilingualTracks).toHaveLength(2);
    expect(bilingualTracks[0]).toEqual(jp);
    expect(bilingualTracks[1]).toMatchObject({ track: 1, codec: "mov_text", language: "eng", isDefault: false });
    for (const stream of ["v:0", "a:0", "s:0"]) expect(packets(bilingual, stream)).toBe(packets(output, stream));
    expect(inspect(bilingual).chapters).toEqual(source.chapters);
    expect(inspect(bilingual).format).toEqual(source.format);
    expect((await extractMp4Captions({ input: bilingual, track: 0 })).cues).toEqual(wanted);
    expect((await extractMp4Captions({ input: bilingual, track: 1 })).cues).toEqual(englishCues);
    expect(await Bun.file(output).bytes()).toEqual(outputBefore);
    const trilingual = join(dir, "trilingual.mp4");
    await addMp4Captions({ input: bilingual, captionsFile: english, language: "fra", append: true, outputLocation: trilingual });
    expect((await listMp4CaptionTracks({ input: trilingual })).map(t => t.language)).toEqual(["jpn", "eng", "fra"]);
    expect(packets(trilingual, "s:0")).toBe(packets(bilingual, "s:0"));
    expect(packets(trilingual, "s:1")).toBe(packets(bilingual, "s:1"));
    expect((await readdir(dir)).filter(n => n.startsWith(".rendrix-add-captions-"))).toEqual([]);
    console.log("CLI append preserves exact Japanese subtitle packets, independent English cues, 51 VFR video packets, AAC priming and chapters");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!/\blibx264\b/u.test(encoders))("caption manifest writes ordered tracks in one verified MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-caption-manifest-"));
  try {
    const input = join(dir, "original.mp4"), multi = join(dir, "日英.mp4"), appended = join(dir, "日英仏.mp4");
    const ja = join(dir, "日本語.vtt"), en = join(dir, "english.srt"), fr = join(dir, "français.srt");
    const meta = join(dir, "chapters.txt"), metadataDir = join(dir, "notes");
    await mkdir(metadataDir);
    const list = join(metadataDir, "tracks.json");
    await Bun.write(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=913\ntitle=問題\n" +
      "[CHAPTER]\nTIMEBASE=1/1000\nSTART=913\nEND=2000\ntitle=解答\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "ffmetadata", "-i", meta,
      "-map", "0:v:0", "-map", "1:a:0", "-map_chapters", "2", "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", input]);
    await Bun.write(ja, "WEBVTT\n\n00:00:00.117 --> 00:00:00.891\n飛鳥文化\n");
    await Bun.write(en, "1\n00:00:00,090 --> 00:00:01,801\nAsuka culture\n");
    await Bun.write(fr, "1\n00:00:00,155 --> 00:00:01,333\nCulture d’Asuka\n");
    const jaTrack = { captionsFile: "../日本語.vtt", language: "jpn" };
    const enTrack = { captionsFile: "../english.srt", language: "eng" };
    await Bun.write(list, JSON.stringify([jaTrack, enTrack]));
    const runArgs = [process.execPath, cli, "add-captions", input, "--caption-manifest", list, "--out", multi];
    expect(JSON.parse(run(runArgs))).toMatchObject({ tracksAdded: 2, captionCount: 2, chapterCount: 2, videoPackets: 40 });
    expect((await listMp4CaptionTracks({ input: multi })).map(({ track, codec, language, isDefault }) =>
      ({ track, codec, language, isDefault }))).toEqual([
      { track: 0, codec: "mov_text", language: "jpn", isDefault: true },
      { track: 1, codec: "mov_text", language: "eng", isDefault: false },
    ]);
    expect((await extractMp4Captions({ input: multi, track: 0 })).cues)
      .toEqual([{ startMs: 117, endMs: 891, text: "飛鳥文化" }]);
    expect((await extractMp4Captions({ input: multi, track: 1 })).cues)
      .toEqual([{ startMs: 90, endMs: 1801, text: "Asuka culture" }]);
    const saved = await Bun.file(multi).bytes();
    const extra = await addMp4CaptionTracks({ input: multi, outputLocation: appended, append: true,
      tracks: [{ captionsFile: fr, language: "fra" }, { captionsFile: en, language: "und" }] });
    expect(extra).toMatchObject({ tracksAdded: 2, captionCount: 2, chapterCount: 2, videoPackets: 40 });
    const languages = await listMp4CaptionTracks({ input: appended });
    expect(languages.map(track => [track.language, track.isDefault]))
      .toEqual([["jpn", true], ["eng", false], ["fra", false], ["und", false]]);
    expect((await extractMp4Captions({ input: appended, track: 2 })).cues)
      .toEqual([{ startMs: 155, endMs: 1333, text: "Culture d’Asuka" }]);
    expect((await extractMp4Captions({ input: appended, track: 3 })).cues)
      .toEqual([{ startMs: 90, endMs: 1801, text: "Asuka culture" }]);
    for (const out of [multi, appended]) {
      expect(inspect(out).chapters).toEqual(inspect(input).chapters);
      for (const stream of ["v:0", "a:0"]) expect(packets(out, stream)).toBe(packets(input, stream));
    }
    for (const stream of ["s:0", "s:1"]) expect(packets(appended, stream)).toBe(packets(multi, stream));
    await Bun.write(en, "1\n00:00:00,090 --> 00:00:02,300\nPast the MP4\n");
    expect(result([...runArgs, "--force"]).stderr.toString()).toContain("run past the MP4");
    expect(await Bun.file(multi).bytes()).toEqual(saved);
    await Bun.write(list, JSON.stringify(Array.from({ length: 17 }, () => jaTrack)));
    expect(result([...runArgs, "--force"]).stderr.toString()).toContain("1 to 16");
    await Bun.write(list, JSON.stringify([{ captionsFile: "https://example.invalid/remote.srt", language: "eng" }]));
    expect(result([...runArgs, "--force"]).stderr.toString()).toContain("local file paths");
    expect(result([...runArgs, "--language", "jpn"]).stderr.toString()).toContain("cannot be combined");
    expect(await Bun.file(multi).bytes()).toEqual(saved);
    expect((await readdir(dir)).filter(n => n.startsWith(".rendrix-add-captions-"))).toEqual([]);
    console.log("One verified MP4 caption remux added ordered Japanese/English tracks and retained old packets, chapters, and AAC priming on append");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

for (const [codec, encoder, flags] of [
  ["HEVC", "libx265", ["-tag:v", "hvc1", "-x265-params", "pools=none:frame-threads=1:log-level=error"]],
  ["AV1", "libaom-av1", ["-cpu-used", "8"]],
] as const) {
  test.skipIf(!new RegExp("\\b" + encoder + "\\b", "u").test(encoders))("API adds SRT to silent " + codec, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-caption-codec-"));
    try {
      const input = join(dir, "in.mp4"), outputLocation = join(dir, "out.mp4"), captionsFile = join(dir, "captions.srt");
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1", "-an",
        "-c:v", encoder, "-threads:v", "1", ...flags, input]);
      await Bun.write(captionsFile, "1\n00:00:00,000 --> 00:00:00,285\n図版\n");
      expect(await addMp4Captions({ input, outputLocation, captionsFile }))
        .toMatchObject({ captionCount: 1, chapterCount: 0, audioPackets: 0, videoPackets: 10 });
      expect(captions(outputLocation)).toEqual([{ startMs: 0, endMs: 285, text: "図版" }]);
      expect(packets(outputLocation, "v:0")).toBe(packets(input, "v:0"));
      await Bun.write(captionsFile, "1\n00:00:00,000 --> 00:00:01,001\nはみ出し\n");
      await expect(addMp4Captions({ input, outputLocation, captionsFile, force: true })).rejects.toThrow("run past the MP4");
      expect(captions(outputLocation)[0]?.text).toBe("図版");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20_000);
}

test("add-captions checks cancellation and CLI disallows duplicate paths", async () => {
  const input = join(tmpdir(), "not-opened.mp4"), outputLocation = join(tmpdir(), "not-written.mp4");
  const captionsFile = join(tmpdir(), "not-read.srt");
  const signal = AbortSignal.abort(new Error("caption job cancelled"));
  await expect(addMp4Captions({ input, outputLocation, captionsFile, signal })).rejects.toThrow("caption job cancelled");
  await expect(addMp4Captions({ input, outputLocation, captionsFile, language: "ja" })).rejects.toThrow("ISO 639-2");
  await expect(addMp4Captions({ input, outputLocation, captionsFile, append: "yes" as never })).rejects.toThrow("append option");
  const invalid = result([process.execPath, cli, "add-captions", input, "--out", outputLocation,
    "--captions", "a.vtt", "--captions", "b.srt"]);
  expect(invalid.exitCode).toBe(1);
  expect(invalid.stderr.toString()).toContain("Pass --captions only once");
  expect(run([process.execPath, cli, "add-captions", "--help"])).toContain("Usage: rendrix add-captions");
});
