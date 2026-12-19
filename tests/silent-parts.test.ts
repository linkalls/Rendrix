import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSilentParts, makeCancelSignal, type SilentPartsResult } from "../packages/rendrix/src/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const settings = { noiseThresholdInDecibels: -35, minDurationInSeconds: 0.15 };
const rate = 48_000;

async function wav(path: string, samples: number, loud: (i: number) => boolean) {
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34); data.write("data", 36); data.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) if (loud(i)) data.writeInt16LE(Math.trunc(12_000 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + 2 * i);
  await writeFile(path, data);
}
const burst = (i: number) => (i >= 9600 && i < 28_800) || (i >= 43_200 && i < 57_600);

function encode(args: string[]) {
  const proc = Bun.spawnSync([ffmpeg, "-v", "error", ...args]);
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
}
function check(parts: { startInSeconds: number; endInSeconds: number }[], expected: number[][], tolerance = 0.0001) {
  expect(parts).toHaveLength(expected.length);
  for (const [i, [start, end]] of expected.entries()) {
    expect(Math.abs(parts[i]!.startInSeconds - start)).toBeLessThan(tolerance);
    expect(Math.abs(parts[i]!.endInSeconds - end)).toBeLessThan(tolerance);
  }
}
async function reference(src: string): Promise<SilentPartsResult> {
  // Keep a failing reference compositor from outliving the test.
  const proc = Bun.spawn([process.execPath, "-e", [
    'import {getSilentParts} from "@remotion/renderer";',
    'try { const result = await getSilentParts({src:process.env.TEST_SILENCE_INPUT,noiseThresholdInDecibels:-35,minDurationInSeconds:0.15});',
    'console.log(JSON.stringify(result)); } catch (error) { console.error(error); process.exit(1); }',
  ].join(" ")], { env: { ...process.env, TEST_SILENCE_INPUT: src }, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill("SIGKILL"), 10_000);
  try {
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    if (code !== 0) throw new Error(stderr || `Reference process exited ${code}`);
    return JSON.parse(stdout);
  } finally { clearTimeout(timer); }
}

test("detects leading, interior, and trailing silence; returns the complement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-silence-test-"));
  try {
    const src = join(dir, "音声 steps.wav");
    await wav(src, 76_800, burst);
    const scanned = await getSilentParts({ src, ...settings });
    expect(scanned.durationInSeconds).toBe(1.6);
    check(scanned.silentParts, [[0, .2], [.6, .9], [1.2, 1.6]]);
    check(scanned.audibleParts, [[.2, .6], [.9, 1.2]]);
    check((await getSilentParts({ src, ...settings, minDurationInSeconds: .35 })).silentParts, [[1.2, 1.6]]);
    const cliFile = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const cli = (...args: string[]) => Bun.spawnSync([process.execPath, cliFile, "silent-parts", ...args], { cwd: dir });
    const before = await readFile(src);
    for (const flags of [["--threshold-db", "-35"], ["--threshold-db=-35"]]) {
      const result = cli("音声 steps.wav", ...flags, "--min-duration", ".15", "--timeout-ms", "8000");
      if (result.exitCode) throw new Error(result.stderr.toString());
      expect(JSON.parse(result.stdout.toString())).toEqual(scanned);
    }
    const invalid = cli("音声 steps.wav", "--threshold-db=NaN");
    expect(invalid.exitCode).not.toBe(0);
    expect(invalid.stderr.toString()).toContain("finite decimal");
    const noTrack = cli("音声 steps.wav", "--audio-stream-index", "1");
    expect(noTrack.exitCode).not.toBe(0);
    expect(noTrack.stderr.toString()).toContain("No audio stream at index 1");
    expect(await readdir(dir)).toEqual(["音声 steps.wav"]);
    expect((await readFile(src)).equals(before)).toBe(true);

    const quiet = join(dir, "quiet.wav");
    await wav(quiet, 12_000, () => false);
    expect(await getSilentParts({ src: quiet, ...settings })).toEqual({
      silentParts: [{ startInSeconds: 0, endInSeconds: .25 }], audibleParts: [], durationInSeconds: .25,
    });
    expect((await getSilentParts({ src: quiet })).silentParts).toEqual([]);

    const rapid = join(dir, "short gaps.wav");
    await wav(rapid, 48_000, i => i % 960 >= 480);
    const fast = await getSilentParts({ src: rapid, ...settings, minDurationInSeconds: .005 });
    expect(fast.silentParts).toHaveLength(50);
    check(fast.silentParts.slice(0, 3), [[0, .01], [.02, .03], [.04, .05]], .0002);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 25_000);

test("AAC with shorter audio than video agrees with the reference API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-silence-reference-"));
  try {
    const sound = join(dir, "bursts.wav"), src = join(dir, "movie.mp4");
    await wav(sound, 76_800, burst);
    encode(["-f", "lavfi", "-i", "color=s=32x32:r=10:d=2.2", "-i", sound,
      "-map", "0:v:0", "-map", "1:a:0", "-c:v", "mpeg4", "-c:a", "aac", "-ac", "2", src]);
    const scanned = await getSilentParts({ src, ...settings });
    expect(scanned.durationInSeconds).toBe(2.2);
    check(scanned.silentParts, [[0, .2], [.6, .9], [1.2, 2.2]]);
    const expected = await reference(src);
    expect(scanned.durationInSeconds).toBe(expected.durationInSeconds);
    check(scanned.silentParts, expected.silentParts.map(x => [x.startInSeconds, x.endInSeconds]), .0001);
    check(scanned.audibleParts, expected.audibleParts.map(x => [x.startInSeconds, x.endInSeconds]), .0001);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 25_000);

test("track selection honors delayed audio timestamps without padding silent samples", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-silence-stream-"));
  try {
    const sound = join(dir, "bursts.wav"), src = join(dir, "offset.mkv");
    await wav(sound, 76_800, burst);
    encode(["-f", "lavfi", "-i", "color=s=32x32:r=10:d=2.3", "-i", sound, "-itsoffset", "0.3", "-i", sound,
      "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0", "-c:v", "mpeg4", "-c:a", "pcm_s16le",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn", src]);
    const first = await getSilentParts({ src, ...settings });
    const second = await getSilentParts({ src, ...settings, audioStreamIndex: 1 });
    check(first.silentParts, [[0, .2], [.6, .9], [1.2, 2.3]], .001);
    check(second.silentParts, [[.3, .5], [.9, 1.2], [1.5, 2.3]], .001);
    expect(await getSilentParts({ src, ...settings, audioLanguage: "JPN" })).toEqual(second);
    const bin = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const cli = (...args: string[]) => Bun.spawnSync([process.execPath, bin, "silent-parts", src, ...args], { cwd: dir });
    const language = cli("--language", "jpn", "--threshold-db", "-35", "--min-duration", ".15");
    if (language.exitCode !== 0) throw new Error(language.stderr.toString());
    expect(JSON.parse(language.stdout.toString())).toEqual(second);
    for (const [args, diagnostic] of [
      [["--language", "fra"], "No audio stream tagged"],
      [["--language", "jp"], "three-letter language tag"],
      [["--language", "jpn", "--language", "eng"], "only once"],
      [["--language", "jpn", "--audio-stream-index", "1"], "cannot be combined"],
    ] as const) {
      const result = cli(...args);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(diagnostic);
    }
    const duplicate = join(dir, "duplicate.mkv");
    encode(["-i", src, "-map", "0", "-c", "copy", "-metadata:s:a:1", "language=eng", duplicate]);
    await expect(getSilentParts({ src: duplicate, audioLanguage: "eng" })).rejects.toThrow("Multiple audio streams tagged");
    await expect(getSilentParts({ src, audioStreamIndex: 2 })).rejects.toThrow("No audio stream");
    await expect(getSilentParts({ src, noiseThresholdInDecibels: Infinity })).rejects.toThrow("noiseThreshold");
    await expect(getSilentParts({ src, minDurationInSeconds: 0 })).rejects.toThrow("minDuration");
    await expect(getSilentParts({ src: "https://example.invalid/sound.wav" })).rejects.toThrow("absolute local");
    const { cancel, cancelSignal } = makeCancelSignal();
    cancel();
    await expect(getSilentParts({ src, cancelSignal })).rejects.toThrow();
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 25_000);

test("CLI scans only the selected MP4 chapter on the editing WAV clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-silence-chapter-"));
  try {
    const audio = join(dir, "narration.wav"), source = join(dir, "lesson.mp4");
    const metadata = join(dir, "chapters.ffmeta"), chapterWav = join(dir, "chapter.wav");
    await wav(audio, 3 * rate, i => (i >= .4 * rate && i < .8 * rate) ||
      (i >= 1.3 * rate && i < 1.75 * rate) || (i >= 2.4 * rate && i < 2.8 * rate));
    await writeFile(metadata, [";FFMETADATA1", ...[[0, 1100], [1100, 2190], [2190, 3000]].flatMap(
      ([start, end], i) => ["[CHAPTER]", "TIMEBASE=1/1000", "START=" + start, "END=" + end, "title=Part " + (i + 1)]
    )].join("\n") + "\n");
    encode(["-f", "lavfi", "-i", "color=s=32x32:r=10:d=3", "-i", audio, "-f", "ffmetadata", "-i", metadata,
      "-map", "0:v:0", "-map", "1:a:0", "-map_chapters", "2", "-c:v", "mpeg4", "-c:a", "aac",
      "-metadata:s:a:0", "language=jpn", source]);
    const bin = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const cli = (...args: string[]) => Bun.spawnSync([process.execPath, bin, ...args], {cwd: dir});
    const before = await readFile(source);
    const settings = {noiseThresholdInDecibels: -35, minDurationInSeconds: .3};
    const scan = cli("silent-parts", source, "--chapter", "2", "--language", "jpn", "--threshold-db", "-35", "--min-duration", ".3");
    if (scan.exitCode !== 0) throw new Error(scan.stderr.toString());
    const report = JSON.parse(scan.stdout.toString()) as SilentPartsResult;
    expect(report).toEqual(await getSilentParts({src: source, chapter: 2, ...settings}));
    expect(report.durationInSeconds).toBe(1.09);
    // The source's earlier quiet region spans 0.5 s but only 0.2 s
    // belongs to chapter 2, so it must not meet the 0.3 s minimum here.
    check(report.silentParts, [[.65, 1.09]], .002);
    expect(await readdir(dir)).not.toContain("chapter.wav");
    const extracted = cli("extract-audio", source, "--chapter", "2", "--out", chapterWav);
    if (extracted.exitCode !== 0) throw new Error(extracted.stderr.toString());
    expect(report).toEqual(await getSilentParts({src: chapterWav, ...settings}));
    const interval = ["--at", "1.100", "--until", "2.190"];
    const timeScan = cli("silent-parts", source, ...interval, "--language", "jpn", "--threshold-db", "-35", "--min-duration", ".3");
    if (timeScan.exitCode !== 0) throw new Error(timeScan.stderr.toString());
    expect(JSON.parse(timeScan.stdout.toString())).toEqual(report);
    expect(await getSilentParts({src: source, startMs: 1100, endMs: 2190, ...settings})).toEqual(report);
    const shorter = await getSilentParts({src: source, startMs: 1400, endMs: 1950, ...settings});
    expect(shorter.durationInSeconds).toBe(.55);
    expect(shorter.silentParts).toEqual([]);
    await expect(getSilentParts({src: source, startMs: 1100})).rejects.toThrow("both startMs and endMs");
    await expect(getSilentParts({src: source, startMs: 2190, endMs: 1100})).rejects.toThrow("ordered");
    await expect(getSilentParts({src: source, startMs: 1100, endMs: 4000})).rejects.toThrow("outside the source");
    expect(cli("silent-parts", source, ...interval, "--chapter", "2").stderr.toString()).toContain("not both");
    expect(cli("silent-parts", source, "--at", "1.1001", "--until", "2.190").stderr.toString()).toContain("three decimal places");
    expect(cli("silent-parts", source, ...interval, "--until", "2.1").stderr.toString()).toContain("only once");
    await expect(getSilentParts({src: source, chapter: 4})).rejects.toThrow("no chapter 4");
    await expect(getSilentParts({src: audio, chapter: 1})).rejects.toThrow(".mp4");
    await expect(getSilentParts({src: source, chapter: 0})).rejects.toThrow("one-based");
    expect((await readFile(source)).equals(before)).toBe(true);
  } finally { await rm(dir, { force: true, recursive: true }); }
}, 25_000);
