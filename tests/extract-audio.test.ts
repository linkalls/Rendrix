import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractAudio as referenceExtractAudio } from "@remotion/renderer";
import { addMp4Audio, extractAudio, makeCancelSignal } from "../packages/rendrix/src/render";
import { listAudioTracks } from "../packages/rendrix/src/extract-audio";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
function run(binary: string, args: string[]) {
  const result = Bun.spawnSync([binary, "-v", "error", ...args]);
  if (result.exitCode !== 0) throw new Error(`${binary} ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout;
}
function packets(path: string, track = 0) {
  const json = run(ffprobe, ["-select_streams", `a:${track}`, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=data_hash", "-of", "json", path]);
  return (JSON.parse(json.toString()).packets as { data_hash: string }[]).map(p => p.data_hash);
}

test("extractAudio selects either AAC track without changing compressed packets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-test-"));
  try {
    const videoSource = join(dir, "二重音声 clip.mp4");
    const audioOutput = join(dir, "音声 output.M4A");
    run(ffmpeg, ["-f", "lavfi", "-i", "color=c=red:s=32x32:r=10:d=0.6",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.6",
      "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=0.6",
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "mpeg4", "-c:a", "aac",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn",
      "-metadata:s:a:0", "handler_name=English Narration", "-metadata:s:a:1", "handler_name=日本語ナレーション", videoSource]);
    const first = packets(videoSource, 0);
    const second = packets(videoSource, 1);
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toEqual(first);
    await extractAudio({ videoSource, audioOutput });
    expect(packets(audioOutput)).toEqual(first);
    const cliFile = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const command = (...args: string[]) => Bun.spawnSync([process.execPath, cliFile, "extract-audio", ...args], { cwd: dir });
    expect(command("--help").stdout.toString()).toContain("rendrix extract-audio INPUT");
    const listing = command("二重音声 clip.mp4", "--list");
    if (listing.exitCode) throw new Error(listing.stderr.toString());
    expect(JSON.parse(listing.stdout.toString())).toEqual({ tracks: [
      { audioStreamIndex: 0, containerStreamIndex: 1, codec: "aac", sampleRateHz: 44100, channels: 1, language: "eng", title: null, handlerName: "English Narration", isDefault: true },
      { audioStreamIndex: 1, containerStreamIndex: 2, codec: "aac", sampleRateHz: 48000, channels: 1, language: "jpn", title: null, handlerName: "日本語ナレーション", isDefault: false },
    ] });
    for (const extra of [["--out", "never.m4a"], ["--language", "jpn"], ["--at", "0"], ["--force"]]) {
      const mixed = command("二重音声 clip.mp4", "--list", ...extra);
      expect(mixed.exitCode).not.toBe(0);
      expect(mixed.stderr.toString()).toContain("--list accepts only");
    }
    expect(await readdir(dir)).not.toContain("never.m4a");
    const silentInput = join(dir, "silent.mp4");
    run(ffmpeg, ["-i", videoSource, "-map", "0:v:0", "-c:v", "libx264", "-threads:v", "1", silentInput]);
    const empty = command("silent.mp4", "--list");
    expect(empty.exitCode).toBe(0);
    expect(JSON.parse(empty.stdout.toString())).toEqual({ tracks: [] });
    expect(packets(audioOutput)).toEqual(first);
    const flags = ["二重音声 clip.mp4", "--out", "音声 output.M4A", "--audio-stream-index", "1"];
    const refused = command(...flags);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr.toString()).toContain("already exists");
    expect(packets(audioOutput)).toEqual(first);
    const wrote = command(...flags, "--force");
    if (wrote.exitCode) throw new Error(wrote.stderr.toString());
    expect(JSON.parse(wrote.stdout.toString())).toEqual({ out: audioOutput, audioStreamIndex: 1 });
    expect(packets(audioOutput)).toEqual(second);
    const languageFlags = ["二重音声 clip.mp4", "--out", "音声 output.M4A", "--force", "--language"];
    const byLanguage = command(...languageFlags, "ENG");
    if (byLanguage.exitCode) throw new Error(byLanguage.stderr.toString());
    expect(JSON.parse(byLanguage.stdout.toString())).toEqual({ out: audioOutput, audioLanguage: "eng" });
    expect(packets(audioOutput)).toEqual(first);
    for (const [args, error] of [
      [["zzz"], "No audio stream tagged"],
      [["en"], "three-letter language"],
      [["eng", "--language", "jpn"], "only once"],
      [["eng", "--audio-stream-index", "0"], "cannot be combined"],
    ] as const) {
      const result = command(...languageFlags, ...args);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(error);
      expect(packets(audioOutput)).toEqual(first);
    }
    const dup = join(dir, "duplicate.mp4");
    run(ffmpeg, ["-i", videoSource, "-map", "0", "-c", "copy", "-metadata:s:a:1", "language=eng", dup]);
    expect(JSON.parse(command("duplicate.mp4", "--list").stdout.toString()).tracks).toMatchObject([
      { audioStreamIndex: 0, language: "eng", handlerName: "English Narration" },
      { audioStreamIndex: 1, language: "eng", handlerName: "日本語ナレーション" },
    ]);
    await expect(extractAudio({ videoSource: dup, audioOutput, audioLanguage: "eng", force: true }))
      .rejects.toThrow("Multiple audio streams tagged");
    expect(packets(audioOutput)).toEqual(first);
    await extractAudio({ videoSource, audioOutput, audioLanguage: "JPN", force: true });
    expect(packets(audioOutput)).toEqual(second);
    expect((await listAudioTracks(audioOutput))[0]).toMatchObject({ language: "jpn", handlerName: "日本語ナレーション" });
    const silent = join(dir, "silent.mp4"), reused = join(dir, "reused.mp4");
    await addMp4Audio({ input: silent, audioFile: audioOutput, outputLocation: reused, language: "jpn", name: "日本語ナレーション" });
    expect(packets(reused)).toEqual(second);
    const timedPackets = (path: string, index: number) => run(ffprobe, ["-select_streams", "a:" + index,
      "-show_packets", "-show_entries", "packet=pts,dts,duration:packet_side_data=side_data_type,skip_samples,discard_padding",
      "-of", "compact", path]).toString();
    expect(timedPackets(audioOutput, 0)).toBe(timedPackets(videoSource, 1));
    expect(timedPackets(reused, 0)).toBe(timedPackets(videoSource, 1));
    const range = join(dir, "jpn-range.wav");
    await extractAudio({ videoSource, audioOutput: range, audioLanguage: "jpn", startMs: 100, endMs: 300 });
    expect(JSON.parse(run(ffprobe, ["-select_streams", "a", "-show_entries", "stream=sample_rate,duration_ts", "-of", "json", range]).toString()).streams)
      .toEqual([{ sample_rate: "48000", duration_ts: 9600 }]);
    const invalid = command(...flags, "--audio-stream-index", "0");
    expect(invalid.exitCode).not.toBe(0);
    expect(invalid.stderr.toString()).toContain("only once");
    const remote = command("https://example.invalid/video.mp4", "--out", "never.m4a");
    expect(remote.exitCode).not.toBe(0);
    expect(remote.stderr.toString()).toContain("local file paths");
    await extractAudio({ videoSource, audioOutput, force: true });
    const aac = join(dir, "rendrix.aac"), reference = join(dir, "remotion.aac");
    await extractAudio({ videoSource, audioOutput: aac });
    // The reference may select a different track in a multitrack source.
    // Give both renderers the same single-track fixture for the byte comparison.
    const single = join(dir, "single.mp4");
    run(ffmpeg, ["-i", videoSource, "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", single]);
    await referenceExtractAudio({ videoSource: single, audioOutput: reference });
    expect((await readFile(aac)).equals(await readFile(reference))).toBe(true);
    await expect(extractAudio({ videoSource, audioOutput, audioStreamIndex: 1 })).rejects.toThrow("already exists");
    expect(packets(audioOutput)).toEqual(first);
    await extractAudio({ videoSource, audioOutput, audioStreamIndex: 1, force: true });
    expect(packets(audioOutput)).toEqual(second);
    const streams = JSON.parse(run(ffprobe, ["-show_entries", "stream=codec_type,codec_name,sample_rate", "-of", "json", audioOutput]).toString()).streams;
    expect(streams).toEqual([{ codec_name: "aac", codec_type: "audio", sample_rate: "48000" }]);
    await expect(extractAudio({ videoSource, audioOutput, audioStreamIndex: 2, force: true })).rejects.toThrow("No audio stream");
    const badOutput = join(dir, "keep.mp3");
    await writeFile(badOutput, "previous file");
    await expect(extractAudio({ videoSource, audioOutput: badOutput, force: true })).rejects.toThrow("without transcoding");
    expect((await readFile(badOutput)).toString()).toBe("previous file");
    expect(packets(audioOutput)).toEqual(second);
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-extract-"))).toBe(false);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test("local non-AAC audio is copied into the matching format, not transcoded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-formats-"));
  try {
    const cases = [
      { container: "webm", codec: "libopus", out: "opus" },
      { container: "mkv", codec: "libvorbis", out: "ogg" },
      { container: "mkv", codec: "flac", out: "flac" },
      { container: "mkv", codec: "libmp3lame", out: "mp3" },
      { container: "mov", codec: "pcm_s24le", out: "wav" },
      { container: "mov", codec: "alac", out: "m4a" },
      { container: "ts", codec: "aac", out: "aac" },
    ];
    for (const [i, {container, codec, out}] of cases.entries()) {
      const videoSource = join(dir, `source-${i}.${container}`);
      const audioOutput = join(dir, `audio-${i}.${out}`);
      run(ffmpeg, ["-f", "lavfi", "-i", "color=c=blue:s=32x32:r=10:d=0.4",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4",
        "-map", "0:v", "-map", "1:a", "-c:v", container === "webm" ? "libvpx" : container === "ts" ? "mpeg2video" : "mpeg4",
        "-threads", "1", "-c:a", codec, videoSource]);
      await extractAudio({ videoSource, audioOutput });
      if (out === "wav") {
        const decoded = (path: string) => run(ffmpeg, ["-i", path, "-map", "0:a:0", "-c:a", "pcm_s24le", "-f", "s24le", "pipe:1"]);
        expect(decoded(audioOutput).equals(decoded(videoSource))).toBe(true);
      } else {
        const expected = packets(videoSource);
        expect(expected.length).toBeGreaterThan(0);
        expect(packets(audioOutput)).toEqual(expected);
      }
    }
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test("absent audio, non-local paths and cancellation cannot create output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-errors-"));
  try {
    const videoSource = join(dir, "no-audio.mp4");
    const audioOutput = join(dir, "output.m4a");
    run(ffmpeg, ["-f", "lavfi", "-i", "color=c=red:s=32x32:r=10:d=0.2", "-c:v", "mpeg4", videoSource]);
    await expect(extractAudio({ videoSource, audioOutput })).rejects.toThrow("No audio stream");
    await expect(extractAudio({ videoSource: "https://example.invalid/video.mp4", audioOutput })).rejects.toThrow("absolute local");
    await expect(extractAudio({ videoSource: "relative.mp4", audioOutput })).rejects.toThrow("absolute local");
    const { cancelSignal, cancel } = makeCancelSignal();
    cancel();
    await expect(extractAudio({ videoSource, audioOutput, cancelSignal })).rejects.toThrow();
    expect(await readdir(dir)).toEqual(["no-audio.mp4"]);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);

test.skipIf(process.platform === "win32")("a shortened AAC remux cannot replace an existing M4A even with force", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-aac-guard-"));
  const old = process.env.RENDRIX_FFMPEG, real = process.env.RENDRIX_TEST_REAL_FFMPEG;
  try {
    const videoSource = join(dir, "source.mp4"), audioOutput = join(dir, "keep.m4a"), shim = join(dir, "short-mux");
    run(ffmpeg, ["-f", "lavfi", "-i", "color=c=blue:s=32x32:r=10:d=0.6",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.6",
      "-c:v", "mpeg4", "-c:a", "aac", videoSource]);
    await writeFile(audioOutput, "previous file");
    await writeFile(shim, '#!/bin/sh\nexec "$RENDRIX_TEST_REAL_FFMPEG" -t 0.3 "$@"\n');
    await chmod(shim, 0o700);
    process.env.RENDRIX_TEST_REAL_FFMPEG = ffmpeg;
    process.env.RENDRIX_FFMPEG = shim;
    await expect(extractAudio({ videoSource, audioOutput, force: true })).rejects.toThrow("changed AAC packets");
    expect((await readFile(audioOutput)).toString()).toBe("previous file");
  } finally {
    if (old === undefined) delete process.env.RENDRIX_FFMPEG;
    else process.env.RENDRIX_FFMPEG = old;
    if (real === undefined) delete process.env.RENDRIX_TEST_REAL_FFMPEG;
    else process.env.RENDRIX_TEST_REAL_FFMPEG = real;
    await rm(dir, { force: true, recursive: true });
  }
}, 30_000);

test.skipIf(process.platform === "win32")("a spurious Opus diagnostic cannot publish a truncated copy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-opus-guard-"));
  const previous = process.env.RENDRIX_FFMPEG;
  const previousReal = process.env.RENDRIX_TEST_REAL_FFMPEG;
  try {
    const videoSource = join(dir, "video.webm");
    const audioOutput = join(dir, "keep.opus");
    const shim = join(dir, "short-ffmpeg");
    run(ffmpeg, ["-f", "lavfi", "-i", "color=c=blue:s=32x32:r=10:d=0.4",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4",
      "-c:v", "libvpx", "-threads", "1", "-c:a", "libopus", videoSource]);
    await writeFile(audioOutput, "previous file");
    await writeFile(shim, [
      "#!/bin/sh",
      "case \"$*\" in",
      "  *' -c:a copy '*)",
      "    log=$(mktemp); trap 'rm -f \"$log\"' EXIT",
      "    \"$RENDRIX_TEST_REAL_FFMPEG\" -t 0.2 \"$@\" 2>\"$log\" || { cat \"$log\" >&2; exit 1; }",
      "    cat \"$log\" >&2",
      "    if ! grep -q 'Error parsing Opus packet header' \"$log\"; then",
      "      echo '[opus @ 0xab12cd] Error parsing Opus packet header.' >&2",
      "    fi;;",
      "  *) exec \"$RENDRIX_TEST_REAL_FFMPEG\" \"$@\";;",
      "esac",
    ].join("\n") + "\n");
    await chmod(shim, 0o700);
    process.env.RENDRIX_TEST_REAL_FFMPEG = ffmpeg;
    process.env.RENDRIX_FFMPEG = shim;
    await expect(extractAudio({ videoSource, audioOutput, force: true })).rejects.toThrow("failed Opus packet verification");
    expect((await readFile(audioOutput)).toString()).toBe("previous file");
    expect((await readdir(dir)).some(name => name.startsWith(".rendrix-extract-"))).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.RENDRIX_FFMPEG;
    else process.env.RENDRIX_FFMPEG = previous;
    if (previousReal === undefined) delete process.env.RENDRIX_TEST_REAL_FFMPEG;
    else process.env.RENDRIX_TEST_REAL_FFMPEG = previousReal;
    await rm(dir, { force: true, recursive: true });
  }
}, 30_000);

test("extract-audio exports the exact decoded chapter samples and preserves the destination on invalid input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-extract-chapter-"));
  try {
    const source = join(dir, "原本.mp4"), meta = join(dir, "chapters.txt"), wav = join(dir, "編集.wav");
    // 813 ms at 44.1 kHz is not sample-aligned and is not an AAC packet boundary.
    await writeFile(meta, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=813\ntitle=第一\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=813\nEND=2100\ntitle=第二\n");
    run(ffmpeg, ["-f", "lavfi", "-i", "color=s=64x64:r=10:d=2.1",
      "-f", "lavfi", "-i", "sine=frequency=413:sample_rate=44100:duration=2.1",
      "-f", "ffmetadata", "-i", meta, "-map", "0:v", "-map", "1:a",
      "-map_chapters", "2", "-c:v", "libx264", "-c:a", "aac", source]);
    const original = await readFile(source);
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const cmd = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "extract-audio", source, "--out", wav, ...args]);
    const pcm = (path: string) => run(ffmpeg, ["-i", path, "-map", "0:a:0", "-c:a", "pcm_s24le", "-f", "s24le", "pipe:1"]);
    const full = pcm(source);
    const split = Math.round(.813 * 44100);
    for (const [chapter, start, end] of [[1, 0, split], [2, split, 92610]] as const) {
      const result = cmd("--chapter", String(chapter), "--force");
      if (result.exitCode) throw new Error(result.stderr.toString());
      expect(JSON.parse(result.stdout.toString())).toEqual({ out: wav, audioStreamIndex: 0, chapter });
      expect(pcm(wav).equals(full.subarray(start * 3, end * 3))).toBe(true);
    }
    const timed = join(dir, "区間.wav");
    const timedCommand = Bun.spawnSync([process.execPath, cli, "extract-audio", source, "--out", timed,
      "--at", "0.813", "--until", "1.417"]);
    if (timedCommand.exitCode) throw new Error(timedCommand.stderr.toString());
    expect(JSON.parse(timedCommand.stdout.toString())).toEqual({ out: timed, audioStreamIndex: 0, startMs: 813, endMs: 1417 });
    expect(pcm(timed).equals(full.subarray(split * 3, Math.round(1.417 * 44100) * 3))).toBe(true);
    const edited = join(dir, "区間差し替え.mp4");
    const reinsert = Bun.spawnSync([process.execPath, cli, "replace-audio", source, "--audio-wav", timed,
      "--out", edited, "--at", "0.813", "--until", "1.417"]);
    if (reinsert.exitCode) throw new Error(reinsert.stderr.toString());
    expect(JSON.parse(reinsert.stdout.toString())).toMatchObject({
      replacedRange: { startSeconds: split / 44100, endSeconds: Math.round(1.417 * 44100) / 44100 },
    });
    const previous = await readFile(wav);
    for (const [args, error] of [
      [["--chapter", "3"], "no chapter 3"], [["--chapter", "0"], "from 1 to 64"],
      [["--chapter", "2", "--chapter", "1"], "only once"],
      [["--at", "0.813"], "requires both"],
      [["--until", "0.813"], "requires both"],
      [["--at", "0.813", "--until", "0.813"], "ordered"],
      [["--at", "0.8135", "--until", "1.417"], "three decimal places"],
      [["--at", "0.813", "--until", "2.101"], "outside the source audio track"],
      [["--chapter", "1", "--at", "0.813", "--until", "1.417"], "cannot be combined"],
    ] as const) {
      const result = cmd("--force", ...args);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(error);
    }
    const bad = join(dir, "wrong.m4a");
    await expect(extractAudio({videoSource: source, audioOutput: bad, chapter: 1}))
      .rejects.toThrow("requires a .wav output");
    await expect(extractAudio({videoSource: source, audioOutput: bad, startMs: 0, endMs: 100}))
      .rejects.toThrow("requires a .wav output");
    const restored = join(dir, "restored.mp4");
    const replacement = Bun.spawnSync([process.execPath, cli, "replace-audio", source, "--chapter", "2",
      "--audio-wav", wav, "--out", restored]);
    if (replacement.exitCode) throw new Error(replacement.stderr.toString());
    expect(JSON.parse(replacement.stdout.toString())).toMatchObject({
      audioSampleRate: 44100, chapterCount: 2, replacedRange: { startSeconds: split / 44100, endSeconds: 2.1 },
    });
    expect((await readFile(wav)).equals(previous)).toBe(true);
    expect((await readFile(source)).equals(original)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual([meta, source, wav, restored, timed, edited].map(p => p.slice(dir.length + 1)).sort());
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 30_000);
