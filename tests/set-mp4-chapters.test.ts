import { expect, test } from "bun:test";
import { chmod, link, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addMp4Audio, addMp4Captions, extractMp4Captions, extractMp4Chapters, removeMp4Audio, removeMp4Captions, setDefaultMp4Audio, setDefaultMp4Caption, setMp4Chapters } from "rendrix/render";
import { mp4FileStatus, publishStagedMp4 } from "../packages/rendrix/src/publish-mp4";
import { chapterManifestFromProbe } from "../packages/rendrix/src/extract-mp4-chapters";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
function run(args: string[]) {
  const p = Bun.spawnSync(args, { stderr: "pipe", stdout: "pipe", timeout: 15_000 });
  if (!p.success) throw new Error(args[0] + ": " + p.stderr.toString());
  return p.stdout;
}
const available = Bun.spawnSync([ffmpeg, "-version"]).success && Bun.spawnSync([ffprobe, "-version"]).success;
const encoders = available ? run([ffmpeg, "-v", "error", "-encoders"]).toString() : "";
const has = (name: string) => new RegExp("\\b" + name + "\\b", "u").test(encoders);
function packets(path: string, stream: string) {
  return run([ffprobe, "-v", "error", "-select_streams", stream, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding",
    "-of", "compact=p=0:nk=0", path]).toString();
}
function decodedAudio(path: string) {
  return new Bun.CryptoHasher("sha256").update(run([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0",
    "-c:a", "pcm_s16le", "-f", "s16le", "-"])).digest("hex");
}
function inspect(path: string) {
  return JSON.parse(run([ffprobe, "-v", "error", "-show_entries", "format=duration:format_tags=title:" +
    "chapter=start_time,end_time:chapter_tags=title", "-of", "json", path]).toString());
}

test.skipIf(!has("libx264") || !has("mov_text"))("set-chapters CLI preserves selectable Japanese and English tracks when setting and clearing chapters", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chapters-with-captions-"));
  try {
    const input = join(dir, "in.mp4"), changed = join(dir, "章あり.mp4"), cleared = join(dir, "章なし.mp4");
    const manifest = join(dir, "chapters.json"), ja = join(dir, "ja.srt"), en = join(dir, "en.srt");
    await Bun.write(ja, "1\n00:00:00,173 --> 00:00:00,810\n問題：薬師寺\n答えを思い出す\n\n2\n00:00:01,170 --> 00:00:01,862\n解答\n\n");
    await Bun.write(en, "1\n00:00:00,255 --> 00:00:01,650\nThink of the answer\n\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-i", ja, "-i", en,
      "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map", "3:s", "-c:v", "libx264", "-threads:v", "1",
      "-c:a", "aac", "-c:s", "mov_text", "-metadata:s:s:0", "language=jpn", "-metadata:s:s:1", "language=eng",
      "-metadata:s:s:0", "handler_name=Japanese", "-metadata:s:s:1", "handler_name=English",
      "-disposition:s:0", "0", "-disposition:s:1", "default+forced", input]);
    const sourceBytes = await Bun.file(input).bytes();
    const want = [{ startMs: 0, title: "問題" }, { startMs: 901, title: "解答" }];
    await Bun.write(manifest, JSON.stringify(want));
    run([process.execPath, cli, "set-chapters", input, "--chapters", manifest, "--out", changed]);
    expect(await extractMp4Chapters({ input: changed })).toEqual(want);
    await setMp4Chapters({ input: changed, outputLocation: cleared, chapters: [] });
    expect(await extractMp4Chapters({ input: cleared })).toEqual([]);
    const subtitleMetadata = (path: string) => run([ffprobe, "-v", "error", "-select_streams", "s",
      "-show_entries", "stream=codec_name,time_base:stream_tags=language,handler_name:stream_disposition=default,forced",
      "-of", "json", path]).toString();
    const sourceMetadata = subtitleMetadata(input);
    expect(JSON.parse(sourceMetadata).streams.map((s: { disposition: unknown; tags: unknown }) =>
      [s.disposition, s.tags])).toEqual([[{ default: 0, forced: 0 }, { language: "jpn", handler_name: "Japanese" }],
      [{ default: 1, forced: 1 }, { language: "eng", handler_name: "English" }]]);
    const cues = await Promise.all([0, 1].map(track => extractMp4Captions({ input, track })));
    for (const output of [changed, cleared]) {
      expect(subtitleMetadata(output)).toBe(sourceMetadata);
      for (const stream of ["v:0", "a:0", "s:0", "s:1"]) expect(packets(output, stream)).toBe(packets(input, stream));
      expect(await Promise.all([0, 1].map(track => extractMp4Captions({ input: output, track })))).toEqual(cues);
    }
    expect(await Bun.file(input).bytes()).toEqual(sourceBytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!has("libx264") || !has("mov_text"))("chapter and caption edits preserve two independently tagged AAC tracks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chapters-multiaudio-"));
  try {
    const path = (name: string) => join(dir, name);
    const source = path("source.mp4"), metadata = path("chapters.json"), subtitle = path("en.srt");
    const chaptered = path("chaptered.mp4"), withCaption = path("captioned.mp4");
    const appended = path("appended.mp4"), defaulted = path("defaulted.mp4"), removed = path("removed.mp4");
    await Bun.write(subtitle, "1\n00:00:00,125 --> 00:00:01,375\nListen in either language\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "lavfi", "-i", "sine=f=660:r=44100:d=2",
      "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn",
      "-metadata:s:a:0", "handler_name=English narration", "-metadata:s:a:1", "handler_name=Japanese narration",
      "-disposition:a:0", "0", "-disposition:a:1", "default", source]);
    const original = await Bun.file(source).bytes();
    const want = [{ startMs: 0, title: "本編" }, { startMs: 715, title: "振り返り" }];
    await Bun.write(metadata, JSON.stringify(want));
    const result = JSON.parse(run([process.execPath, cli, "set-chapters", source, "--chapters", metadata, "--out", chaptered]).toString());
    const packetData = ["v:0", "a:0", "a:1"].map(stream => packets(source, stream));
    expect(result.audioPackets).toBe(packetData.slice(1).reduce((total, track) => total + track.trim().split("\n").length, 0));
    const auditAudio = (file: string) => JSON.parse(run([ffprobe, "-v", "error", "-select_streams", "a", "-show_entries",
      "stream=sample_rate,time_base,duration_ts:stream_tags=language,handler_name:stream_disposition=default",
      "-of", "json", file]).toString()).streams;
    const audio = auditAudio(source);
    expect(audio.map((track: { tags: {language: string}; disposition: {default: number} }) =>
      [track.tags.language, track.disposition.default])).toEqual([["eng", 0], ["jpn", 1]]);
    await addMp4Captions({ input: chaptered, outputLocation: withCaption, captionsFile: subtitle, language: "eng" });
    await addMp4Captions({ input: withCaption, outputLocation: appended, captionsFile: subtitle, language: "jpn", append: true });
    await setDefaultMp4Caption({ input: appended, outputLocation: defaulted, language: "jpn" });
    await removeMp4Captions({ input: defaulted, outputLocation: removed, language: "eng" });
    for (const output of [chaptered, withCaption, appended, defaulted, removed]) {
      expect(await extractMp4Chapters({ input: output })).toEqual(want);
      expect(auditAudio(output)).toEqual(audio);
      expect(["v:0", "a:0", "a:1"].map(stream => packets(output, stream))).toEqual(packetData);
    }
    const alt = path("english-default.mp4"), reset = path("japanese-default.mp4");
    expect(JSON.parse(run([process.execPath, cli, "set-default-audio", defaulted, "--language", "ENG", "--out", alt])
      .toString())).toMatchObject({ defaultTrack: 0, chapterCount: 2 });
    expect(await extractMp4Chapters({ input: alt })).toEqual(want);
    expect(auditAudio(alt)).toEqual(audio.map((track: { disposition: object }, i: number) =>
      ({ ...track, disposition: { ...track.disposition, default: Number(i === 0) } })));
    const tracks = ["v:0", "a:0", "a:1", "s:0", "s:1"];
    expect(tracks.map(stream => packets(alt, stream))).toEqual(tracks.map(stream => packets(defaulted, stream)));
    const auditSubtitles = (file: string) => run([ffprobe, "-v", "error", "-select_streams", "s",
      "-show_entries", "stream_tags=language,handler_name:stream_disposition", "-of", "json", file]).toString();
    expect(auditSubtitles(alt)).toBe(auditSubtitles(defaulted));
    expect((await setDefaultMp4Audio({ input: alt, outputLocation: reset, track: 1 })).defaultTrack).toBe(1);
    expect(auditAudio(reset)).toEqual(audio);
    await expect(setDefaultMp4Audio({ input: alt, outputLocation: reset, track: 2, force: true })).rejects.toThrow("does not exist");
    await expect(setDefaultMp4Audio({ input: alt, outputLocation: reset, language: "fra", force: true })).rejects.toThrow("No audio track");
    expect(auditAudio(reset)).toEqual(audio);
    expect(await Bun.file(source).bytes()).toEqual(original);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!has("libx264"))("set-chapters CLI replaces VFR MP4 chapters while preserving video and AAC priming", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-chapter-edit-"));
  try {
    const input = join(dir, "original.mp4"), changed = join(dir, "章あり.mp4"), clean = join(dir, "unmarked.mp4");
    const metadata = join(dir, "old.txt"), json = join(dir, "indices.json");
    await Bun.write(metadata, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=old chapter\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x96:r=30:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-f", "ffmetadata", "-i", metadata, "-map", "0:v", "-map", "1:a",
      "-map_chapters", "2", "-metadata", "title=untouched", "-vf", "select='not(eq(mod(n,7),3))'",
      "-fps_mode", "vfr", "-c:v", "libx264", "-threads:v", "2", "-c:a", "aac", input]);
    const sourceBytes = await Bun.file(input).bytes();
    const wanted = [{ startMs: 0, title: "はじめ #=; \\" + " 春" }, { startMs: 837, title: "こたえ" }];
    await Bun.write(json, JSON.stringify(wanted));
    const args = [process.execPath, cli, "set-chapters", input, "--chapters", json, "--out", changed];
    const result = JSON.parse(run(args).toString());
    expect(result).toMatchObject({ chapterCount: 2, videoPackets: 51, durationSeconds: 2 });
    expect(result.audioPackets).toBeGreaterThan(90);
    expect(inspect(changed).chapters.map((c: { start_time: string; end_time: string; tags: { title: string } }) =>
      [c.start_time, c.end_time, c.tags.title])).toEqual([["0.000000","0.837000",wanted[0]!.title],["0.837000","2.000000","こたえ"]]);
    expect(inspect(changed).format.tags.title).toBe("untouched");
    expect(packets(changed,"v:0")).toBe(packets(input,"v:0"));
    expect(packets(changed,"a:0")).toBe(packets(input,"a:0"));
    expect(packets(changed,"a:0")).toContain("skip_samples=1024");
    expect(decodedAudio(changed)).toBe(decodedAudio(input));

    const extraction = run([process.execPath, cli, "extract-chapters", changed]);
    expect(JSON.parse(extraction.toString())).toEqual(wanted);
    expect(extraction[extraction.length - 1]).toBe(10);
    expect(await extractMp4Chapters({ input: changed })).toEqual(wanted);
    expect(await extractMp4Chapters({ input })).toEqual([{ startMs: 0, title: "old chapter" }]);
    const roundTrip = join(dir, "round trip.mp4"), manifest = join(dir, "exported.json");
    await Bun.write(manifest, extraction);
    run([process.execPath, cli, "set-chapters", changed, "--chapters", manifest, "--out", roundTrip]);
    expect(inspect(roundTrip).chapters).toEqual(inspect(changed).chapters);
    expect(packets(roundTrip, "v:0")).toBe(packets(input, "v:0"));
    expect(packets(roundTrip, "a:0")).toBe(packets(input, "a:0"));

    const outputBytes = await Bun.file(changed).bytes();
    expect(Bun.spawnSync(args).stderr.toString()).toContain("Output already exists");
    await expect(setMp4Chapters({ input, outputLocation: changed, force: true, chapters: [
      { startMs: 0, title: "start" }, { startMs: 2000, title: "out of bounds" },
    ] })).rejects.toThrow("before the end of the MP4");
    expect(await Bun.file(changed).bytes()).toEqual(outputBytes);
    const alias = join(dir, "same-inode.mp4");
    await link(input, alias);
    await expect(setMp4Chapters({ input, outputLocation: alias, chapters: wanted, force: true })).rejects.toThrow("differ from the input");

    const without = await setMp4Chapters({ input: changed, outputLocation: clean, chapters: [] });
    expect(without).toMatchObject({ chapterCount: 0, videoPackets: 51, audioPackets: result.audioPackets });
    expect(inspect(clean).chapters).toEqual([]);
    expect(await extractMp4Chapters({ input: clean })).toEqual([]);
    expect(packets(clean,"v:0")).toBe(packets(input,"v:0"));
    expect(packets(clean,"a:0")).toBe(packets(input,"a:0"));
    expect(await Bun.file(input).bytes()).toEqual(sourceBytes);
    expect(inspect(input).chapters[0].tags.title).toBe("old chapter");
    expect((await readdir(dir)).some(n => n.startsWith(".rendrix-set-chapters-"))).toBe(false);
    console.log("Chapter round trip: JSON at 0 and 837 ms, 51 VFR video packets and the entire AAC track unchanged");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

for (const [codec, encoder, flags] of [
  ["HEVC", "libx265", ["-tag:v", "hvc1", "-x265-params", "pools=none:frame-threads=1:log-level=error"]],
  ["AV1", "libaom-av1", ["-cpu-used", "8"]],
] as const) {
  test.skipIf(!has(encoder))("setMp4Chapters adds a chapter to silent " + codec, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-chapter-codec-"));
    try {
      const input = join(dir, "in.mp4"), outputLocation = join(dir, "out.mp4");
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1", "-an",
        "-c:v", encoder, "-threads:v", "1", ...flags, input]);
      expect(await setMp4Chapters({ input, outputLocation, chapters: [{ startMs: 0, title: "章" }] }))
        .toMatchObject({ chapterCount: 1, videoPackets: 10, audioPackets: 0 });
      expect(packets(outputLocation,"v:0")).toBe(packets(input,"v:0"));
      expect(inspect(outputLocation).chapters[0].tags.title).toBe("章");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20_000);
}

test("setMp4Chapters checks cancellation and CLI rejects ambiguous flags", async () => {
  await expect(setMp4Chapters({ input: join(tmpdir(),"not-opened.mp4"), outputLocation: join(tmpdir(),"unused.mp4"),
    chapters: [], signal: AbortSignal.abort(new Error("already cancelled")) })).rejects.toThrow("already cancelled");
  const r = Bun.spawnSync([process.execPath, cli, "set-chapters", "in.mp4", "--out", "out.mp4",
    "--chapters", "a.json", "--chapters", "b.json"]);
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("Pass --chapters only once");
  expect(run([process.execPath, cli, "set-chapters", "--help"]).toString()).toContain("Usage: rendrix set-chapters");
  expect(run([process.execPath, cli, "extract-chapters", "--help"]).toString()).toContain("Usage: rendrix extract-chapters");
  await expect(extractMp4Chapters({ input: join(tmpdir(), "not-opened.mp4"),
    signal: AbortSignal.abort(new Error("already cancelled")) })).rejects.toThrow("already cancelled");
  const duplicate = Bun.spawnSync([process.execPath, cli, "extract-chapters", "in.mp4", "--timeout-ms", "1000", "--timeout-ms", "2000"]);
  expect(duplicate.exitCode).toBe(1);
  expect(duplicate.stderr.toString()).toContain("Pass --timeout-ms only once");
});


test("chapter extraction preserves text, handles millisecond rounding, and rejects lossy layouts", () => {
  const meta = { start_time: "0.000000", duration: "2.000000" };
  const marker = (start_time: string, end_time: string, title: string) => ({ start_time, end_time, tags: { title } });
  expect(chapterManifestFromProbe({ format: meta })).toEqual([]);
  expect(chapterManifestFromProbe({ format: meta, chapters: [
    marker("0.000000", "0.612499", "問題 #1"), marker("0.612499", "2.000000", "答え=四天王"),
  ] })).toEqual([{ startMs: 0, title: "問題 #1" }, { startMs: 612, title: "答え=四天王" }]);
  expect(() => chapterManifestFromProbe({ format: { ...meta, start_time: "1.000000" },
    chapters: [marker("1.000000", "2.000000", "one")] })).toThrow("starting at zero");
  expect(() => chapterManifestFromProbe({ format: meta, chapters: [
    marker("0.000000", "0.500000", "a"), marker("0.837000", "2.000000", "gap"),
  ] })).toThrow("chapter 1 title or timing does not match");
  expect(() => chapterManifestFromProbe({ format: meta, chapters: [
    marker("0.000000", "0.000499", "a"), marker("0.000499", "2.000000", "would collapse"),
  ] })).toThrow("startMs must begin at 0 and increase");
  expect(() => chapterManifestFromProbe({ format: meta, chapters: [marker("0.000000", "2.000000", " ")] }))
    .toThrow("nonempty UTF-8 title");
  expect(() => chapterManifestFromProbe({ format: meta, chapters: [marker("0.000000", "0.000000", "empty time")] }))
    .toThrow("invalid time range");
});

test("MP4 file publication preserves a late or changed destination", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mp4-publish-"));
  try {
    const staged = join(dir, "staged.mp4"), output = join(dir, "out.mp4");
    await Bun.write(staged, "verified MP4");
    const missing = await mp4FileStatus(output);
    expect(missing).toBeNull();
    await Bun.write(output, "new file made while editing");
    await expect(publishStagedMp4(staged, output, missing)).rejects.toThrow("Output appeared");
    expect(await Bun.file(output).text()).toBe("new file made while editing");
    const original = (await mp4FileStatus(output))!;
    await Bun.write(output, "changed data");
    await expect(publishStagedMp4(staged, output, original)).rejects.toThrow("Output changed");
    expect(await Bun.file(output).text()).toBe("changed data");
    const current = (await mp4FileStatus(output))!;
    await expect(publishStagedMp4(staged, output, current, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
    expect(await Bun.file(staged).text()).toBe("verified MP4");
    expect(await Bun.file(output).text()).toBe("changed data");
    await publishStagedMp4(staged, output, current);
    expect(await Bun.file(output).text()).toBe("verified MP4");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(process.platform === "win32" || !has("libx264"))(
  "MP4 editing rejects an input modified after the mux and preserves the earlier destination", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-mp4-edit-snapshot-"));
    try {
      const input = join(dir, "source.mp4"), output = join(dir, "existing.mp4"),
        captions = join(dir, "captions.srt"), chapterFile = join(dir, "chapters.json"), wrapper = join(dir, "ffprobe-shim");
      // In an isolated CLI test, change one actual file as verification
      // begins on the staged MP4, then run the ordinary FFprobe.
      await Bun.write(wrapper, [
        "#!/bin/sh", "for arg; do", '  case "$arg" in',
        '    */.rendrix-set-chapters-*/output.mp4|*/.rendrix-add-captions-*/output.mp4)',
        '      printf "%s" changed >> "$TEST_EDIT_CHANGED_FILE"; break;;',
        "  esac", "done", 'exec "$TEST_ORIGINAL_FFPROBE" "$@"', "",
      ].join("\n"));
      await chmod(wrapper, 0o700);
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=s=96x64:r=10:d=1",
        "-c:v", "libx264", "-threads:v", "1", input]);
      await Bun.write(captions, "1\n00:00:00,000 --> 00:00:00,700\n飛鳥文化\n");
      await Bun.write(chapterFile, JSON.stringify([{ startMs: 0, title: "問題" }]));
      await Bun.write(output, "previous output");
      const execute = (command: string, option: string, path: string, changed: string) =>
        Bun.spawnSync([process.execPath, cli, command, input, option, path, "--out", output, "--force"], {
          stderr: "pipe", stdout: "pipe", timeout: 15_000, env: { ...process.env,
            RENDRIX_FFPROBE: wrapper, TEST_ORIGINAL_FFPROBE: ffprobe, TEST_EDIT_CHANGED_FILE: changed },
        });
      const captionFailure = execute("add-captions", "--captions", captions, captions);
      expect(captionFailure.exitCode).toBe(1);
      expect(captionFailure.stderr.toString()).toContain("Caption file changed during editing");
      expect(await Bun.file(output).text()).toBe("previous output");
      const sourceFailure = execute("set-chapters", "--chapters", chapterFile, input);
      expect(sourceFailure.exitCode).toBe(1);
      expect(sourceFailure.stderr.toString()).toContain("Source MP4 changed during editing");
      expect(await Bun.file(output).text()).toBe("previous output");
      const outputFailure = execute("set-chapters", "--chapters", chapterFile, output);
      expect(outputFailure.exitCode).toBe(1);
      expect(outputFailure.stderr.toString()).toContain("Output changed during MP4 editing");
      expect(await Bun.file(output).text()).toMatch(/^previous output(?:changed)+$/u);
      expect((await readdir(dir)).filter(n => n.startsWith(".rendrix-"))).toEqual([]);
      console.log("MP4 edits rejected a changed source, caption sidecar, and destination without publishing a staged file");
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000);

test.skipIf(!has("libx264") || !has("mov_text") || !has("aac"))("audio append and removal preserve kept packets, defaults, and chapters", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-add-audio-"));
  try {
    const path = (name: string) => join(dir, name);
    const original = path("source.mp4"), source = path("chaptered.mp4"), output = path("bilingual.mp4");
    const caption = path("en.srt"), take = path("日本語.m4a"), short = path("short.m4a"), refused = path("refused.mp4");
    await Bun.write(caption, "1\n00:00:00,125 --> 00:00:01,375\nSelectable caption\n");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=20:d=2",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=2", "-i", caption, "-map", "0:v", "-map", "1:a", "-map", "2:s",
      "-c:v", "libx264", "-threads:v", "1", "-c:a", "aac", "-c:s", "mov_text",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:0", "handler_name=English", "-disposition:a:0", "default",
      "-disposition:s:0", "forced+default", original]);
    const chapters = [{ startMs: 0, title: "Intro" }, { startMs: 900, title: "Lesson" }];
    await setMp4Chapters({ input: original, outputLocation: source, chapters });
    for (const [file, duration] of [[take, "2"], [short, "1.99"]] as const) {
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=880:r=44100:d=" + duration, "-c:a", "aac", file]);
    }
    const before = await Bun.file(source).bytes(), takeBefore = await Bun.file(take).bytes();
    const made = JSON.parse(run([process.execPath, cli, "add-audio", source, "--audio-m4a", take,
      "--language", "jpn", "--name", "日本語 <解説>", "--out", output]).toString());
    expect(made.addedTrack).toBe(1);
    for (const stream of ["v:0", "a:0", "s:0"]) expect(packets(output, stream)).toBe(packets(source, stream));
    expect(packets(output, "a:1")).toBe(packets(take, "a:0"));
    expect(await extractMp4Chapters({ input: output })).toEqual(chapters);
    const streams = JSON.parse(run([ffprobe, "-v", "error", "-select_streams", "a",
      "-show_entries", "stream_tags=language,handler_name:stream_disposition=default", "-of", "json", output]).toString()).streams;
    expect(streams).toEqual([
      { disposition: { default: 1 }, tags: { language: "eng", handler_name: "English" } },
      { disposition: { default: 0 }, tags: { language: "jpn", handler_name: "日本語 <解説>" } },
    ]);
    await expect(addMp4Audio({ input: source, audioFile: short, outputLocation: refused })).rejects.toThrow("exact video duration");
    expect(await Bun.file(refused).exists()).toBe(false);
    const alias = path("alias.mp4");
    await link(take, alias);
    await expect(addMp4Audio({ input: source, audioFile: take, outputLocation: alias, force: true })).rejects.toThrow("differ from the M4A input");
    expect(await Bun.file(source).bytes()).toEqual(before);
    expect(await Bun.file(take).bytes()).toEqual(takeBefore);

    const japanese = path("japanese.mp4"), quiet = path("quiet.mp4");
    const dropped = JSON.parse(run([process.execPath, cli, "remove-audio", output, "--language", "ENG",
      "--out", japanese]).toString());
    expect(dropped.removedTracks).toBe(1);
    expect(packets(japanese, "a:0")).toBe(packets(take, "a:0"));
    const promoted = JSON.parse(run([ffprobe, "-v", "error", "-select_streams", "a",
      "-show_entries", "stream_tags=language,handler_name:stream_disposition=default", "-of", "json", japanese]).toString()).streams;
    expect(promoted).toEqual([{ disposition: { default: 1 }, tags: { language: "jpn", handler_name: "日本語 <解説>" } }]);
    const muted = JSON.parse(run([process.execPath, cli, "remove-audio", output, "--all", "--out", quiet]).toString());
    expect(muted.removedTracks).toBe(2);
    expect(packets(quiet, "a:0")).toBe("");
    for (const edited of [japanese, quiet]) {
      for (const stream of ["v:0", "s:0"]) expect(packets(edited, stream)).toBe(packets(source, stream));
      expect(await extractMp4Chapters({ input: edited })).toEqual(chapters);
      expect(inspect(edited).format.duration).toBe(inspect(source).format.duration);
    }
    const sameLang = path("same-language.mp4"), keptDefault = path("kept-default.mp4");
    await addMp4Audio({ input: source, audioFile: take, outputLocation: sameLang, language: "eng" });
    const sameLangBefore = await Bun.file(sameLang).bytes();
    await expect(removeMp4Audio({ input: sameLang, language: "eng", outputLocation: refused })).rejects.toThrow("Multiple audio tracks tagged eng");
    expect(await Bun.file(refused).exists()).toBe(false);
    await expect(removeMp4Audio({ input: sameLang, track: 1, outputLocation: sameLang, force: true })).rejects.toThrow("output must differ");
    await removeMp4Audio({ input: sameLang, track: 1, outputLocation: keptDefault });
    expect(packets(keptDefault, "a:0")).toBe(packets(source, "a:0"));
    expect(await Bun.file(sameLang).bytes()).toEqual(sameLangBefore);

    const silent = path("silent.mp4"), first = path("first.mp4");
    run([ffmpeg, "-v", "error", "-i", source, "-map", "0:v:0", "-map_chapters", "-1", "-c", "copy", silent]);
    expect((await addMp4Audio({ input: silent, audioFile: take, outputLocation: first })).addedTrack).toBe(0);
    expect(packets(first, "v:0")).toBe(packets(silent, "v:0"));
    expect(packets(first, "a:0")).toBe(packets(take, "a:0"));
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
