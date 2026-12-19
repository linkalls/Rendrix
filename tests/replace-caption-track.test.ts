import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addMp4Captions, addMp4CaptionTracks, setMp4Chapters } from "../packages/rendrix/src/set-mp4-chapters";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const run = (bin: string, args: string[]) => {
  const result = Bun.spawnSync([bin, ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString();
};
const mediaAvailable = [ffmpeg, ffprobe].every(bin => {
  try { return Bun.spawnSync([bin, "-version"]).exitCode === 0; } catch { return false; }
});

test.skipIf(!mediaAvailable)("replaces only one selectable subtitle, leaving the AAC, video, other subtitle and chapters intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-replace-caption-"));
  const file = (name: string) => join(dir, name);
  const original = file("original.mp4"), labeled = file("labeled.mp4");
  const input = file("input.mp4"), output = file("output.mp4");
  const subtitle = async (name: string, text: string) => {
    const path = file(name);
    await writeFile(path, "1\n00:00:00,230 --> 00:00:00,920\n" + text + "\n");
    return path;
  };
  const stream = (path: string, index: number) => run(ffmpeg, ["-v", "error", "-i", path,
    "-map", "0:s:" + index, "-f", "srt", "pipe:1"]);
  try {
    run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=96x64:r=24:d=2",
      "-f", "lavfi", "-i", "sine=frequency=420:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-c:a", "aac", original]);
    await setMp4Chapters({ input: original, outputLocation: labeled, chapters: [
      { startMs: 0, title: "Introduction" }, { startMs: 1000, title: "港" },
    ] });
    await addMp4CaptionTracks({ input: labeled, outputLocation: input, tracks: [
      { captionsFile: await subtitle("jpn.srt", "旧字幕"), language: "jpn" },
      { captionsFile: await subtitle("eng.srt", "Original English"), language: "eng" },
    ] });
    const captionsFile = await subtitle("replacement.srt", "修正版の字幕");
    const result = await addMp4Captions({ input, outputLocation: output, captionsFile, replaceTrack: 0 });
    expect(result.captionCount).toBe(1);
    expect(result.chapterCount).toBe(2);
    expect(stream(output, 0)).toContain("修正版の字幕");
    expect(stream(output, 0)).toContain("00:00:00,230 --> 00:00:00,920");
    expect(stream(output, 1)).toBe(stream(input, 1));
    const inspect = (path: string) => JSON.parse(run(ffprobe, ["-v", "error",
      "-show_entries", "stream=codec_type:stream_tags=language:stream_disposition=default:chapter", "-of", "json", path]));
    expect(inspect(output)).toEqual(inspect(input));
    const committed = await readFile(output);
    await expect(addMp4Captions({ input, outputLocation: output, captionsFile, replaceTrack: 2, force: true }))
      .rejects.toThrow("does not exist");
    expect(await readFile(output)).toEqual(committed);
    await expect(addMp4Captions({ input, outputLocation: output, captionsFile, replaceTrack: 1, append: true, force: true }))
      .rejects.toThrow("Cannot append and replace");
    const cliPath = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    run(process.execPath, [cliPath, "add-captions", input, "--out", output, "--captions", captionsFile,
      "--replace-language", "ENG", "--language", "fra", "--force"]);
    expect(stream(output, 0)).toBe(stream(input, 0));
    expect(stream(output, 1)).toContain("修正版の字幕");
    expect(inspect(output).streams.filter((track: { codec_type: string }) => track.codec_type === "subtitle")[1]?.tags?.language).toBe("fra");
    const updated = await readFile(output);
    const duplicate = file("duplicate.mp4");
    await addMp4CaptionTracks({ input: labeled, outputLocation: duplicate, tracks: [
      { captionsFile: file("jpn.srt"), language: "jpn" },
      { captionsFile: await subtitle("jpn-alt.srt", "別の日本語字幕"), language: "jpn" },
    ] });
    const retag = (src: string, ...args: string[]) => run(process.execPath,
      [cliPath, "add-captions", src, "--out", output, "--captions", captionsFile, "--force", ...args]);
    expect(() => retag(duplicate, "--replace-language", "jpn")).toThrow("Multiple subtitle tracks tagged jpn (0, 1)");
    expect(() => retag(input, "--replace-language", "deu")).toThrow("No selectable subtitle track tagged deu");
    expect(() => retag(input, "--replace-language", "ja-JP")).toThrow("three-letter MP4 tag");
    expect(() => retag(input, "--replace-language", "eng", "--replace-track", "1")).toThrow("not both");
    expect(() => retag(input, "--replace-language", "eng", "--append")).toThrow("cannot be combined");
    expect(() => retag(input, "--replace-language", "eng", "--replace-language", "jpn")).toThrow("only once");
    expect(await readFile(output)).toEqual(updated);
    const shifted = file("offset.mp4"), late = file("late.mp4");
    const sourceBytes = await readFile(input);
    const signature = (path: string, specifier: string) => run(ffprobe, ["-v", "error", "-select_streams", specifier,
      "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash", "-of", "csv=p=0", path]);
    await writeFile(captionsFile, "1\n00:00:00,005 --> 00:00:00,100\nOmit at start\n\n" +
      "2\n00:00:00,230 --> 00:00:00,920\n調整後\n\n" +
      "3\n00:00:01,820 --> 00:00:01,990\n末尾\n");
    const shift = (dst: string, ...extra: string[]) => run(process.execPath,
      [cliPath, "add-captions", input, "--out", dst, "--captions", captionsFile, "--replace-language", "jpn", ...extra]);
    shift(shifted, "--offset-ms", "-300");
    expect(stream(shifted, 0)).not.toContain("Omit at start");
    expect(stream(shifted, 0)).toContain("00:00:00,000 --> 00:00:00,620\n調整後");
    shift(late, "--offset-ms=+100");
    expect(stream(late, 0)).toContain("00:00:01,920 --> 00:00:02,000\n末尾");
    for (const dst of [shifted, late]) {
      expect(inspect(dst)).toEqual(inspect(input));
      for (const specifier of ["v:0", "a:0", "s:1"]) expect(signature(dst, specifier)).toBe(signature(input, specifier));
    }
    const beforeShifted = await readFile(shifted);
    expect(() => shift(shifted, "--offset-ms=3000", "--force")).toThrow("leaves no cues");
    expect(() => shift(shifted, "--offset-ms=1.5", "--force")).toThrow("requires integer milliseconds");
    expect(() => shift(shifted, "--offset-ms=86400001", "--force")).toThrow("Caption offsetMs must be an integer");
    expect(await readFile(shifted)).toEqual(beforeShifted);
    expect(await readFile(input)).toEqual(sourceBytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);

test.skipIf(!mediaAvailable)("MP4 CLI selects a default subtitle or removes tracks without changing other media", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remove-caption-"));
  const file = (name: string) => join(dir, name);
  const original = file("original.mp4"), labeled = file("labeled.mp4");
  const input = file("input.mp4"), output = file("output.mp4");
  const cliPath = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
  const inspect = (path: string) => JSON.parse(run(ffprobe, ["-v", "error",
    "-show_entries", "stream=codec_type:stream_tags=language:stream_disposition=default:chapter", "-of", "json", path]));
  try {
    run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=96x64:r=24:d=2",
      "-f", "lavfi", "-i", "sine=frequency=420:sample_rate=48000:duration=2",
      "-c:v", "libx264", "-c:a", "aac", original]);
    await setMp4Chapters({ input: original, outputLocation: labeled, chapters: [{ startMs: 0, title: "港" }] });
    const tracks = [{ language: "jpn", text: "日本語" }, { language: "eng", text: "English" }, { language: "fra", text: "Français" }];
    await addMp4CaptionTracks({ input: labeled, outputLocation: input, tracks: await Promise.all(tracks.map(async ({ language, text }) => {
      const captionsFile = file(language + ".srt");
      await writeFile(captionsFile, "1\n00:00:00,230 --> 00:00:00,920\n" + text + "\n");
      return { captionsFile, language };
    })) });
    const originalBytes = await readFile(input);
    const defaults = file("english-default.mp4");
    const setDefault = (...args: string[]) =>
      run(process.execPath, [cliPath, "set-default-caption", input, "--out", defaults, ...args]);
    expect(JSON.parse(setDefault("--language", "ENG"))).toMatchObject({ defaultTrack: 1, chapterCount: 1 });
    const before = inspect(input), after = inspect(defaults);
    for (const track of before.streams.filter((t: { codec_type: string }) => t.codec_type === "subtitle").entries()) {
      const [i, props] = track;
      props.disposition.default = Number(i === 1);
      const srt = (path: string) => run(ffmpeg, ["-v", "error", "-i", path, "-map", "0:s:" + i, "-f", "srt", "pipe:1"]);
      expect(srt(defaults)).toBe(srt(input));
    }
    expect(after).toEqual(before);
    const defaultBytes = await readFile(defaults);
    expect(() => setDefault("--force", "--track", "3")).toThrow("does not exist");
    expect(() => setDefault("--track", "0")).toThrow("already exists");
    expect(() => setDefault("--force", "--language", "deu")).toThrow("No selectable subtitle track tagged deu");
    expect(() => setDefault("--force", "--track", "1", "--language", "eng")).toThrow("Usage:");
    expect(() => setDefault("--force", "--language", "eng", "--language", "fra")).toThrow("only once");
    expect(() => setDefault("--force", "--language", "en-US")).toThrow("three-letter MP4 tag");
    const duplicateDefaults = file("duplicate-defaults.mp4");
    await addMp4CaptionTracks({ input: labeled, outputLocation: duplicateDefaults, tracks: [
      { captionsFile: file("jpn.srt"), language: "jpn" }, { captionsFile: file("fra.srt"), language: "jpn" },
    ] });
    expect(() => run(process.execPath, [cliPath, "set-default-caption", duplicateDefaults, "--out", defaults,
      "--force", "--language", "jpn"])).toThrow("Multiple subtitle tracks tagged jpn (0, 1); choose one with --track");
    expect(await readFile(defaults)).toEqual(defaultBytes);
    expect(JSON.parse(setDefault("--force", "--track", "0")).defaultTrack).toBe(0);
    expect(inspect(defaults)).toEqual(inspect(input));
    const remove = (...args: string[]) => run(process.execPath, [cliPath, "remove-captions", input, "--out", output, ...args]);
    const languages = () => inspect(output).streams.filter((t: { codec_type: string }) => t.codec_type === "subtitle")
      .map((t: { tags: { language: string } }) => t.tags.language);
    expect(JSON.parse(remove("--language", "ENG")).chapterCount).toBe(1);
    expect(languages()).toEqual(["jpn", "fra"]);
    expect(run(ffmpeg, ["-v", "error", "-i", output, "-map", "0:s:1", "-f", "srt", "pipe:1"]))
      .toContain("00:00:00,230 --> 00:00:00,920\nFrançais");
    const committed = await readFile(output);
    expect(() => remove("--force", "--track", "3")).toThrow("does not exist");
    expect(() => remove("--force", "--track", "0", "--all")).toThrow("Usage:");
    expect(() => remove("--force", "--language", "eng", "--track", "1")).toThrow("Usage:");
    expect(() => remove("--force", "--language", "eng", "--all")).toThrow("Usage:");
    expect(() => remove("--force", "--language", "eng", "--language", "fra")).toThrow("only once");
    expect(() => remove("--force", "--language", "en-US")).toThrow("three-letter MP4 tag");
    expect(() => remove("--force", "--language", "deu")).toThrow("No selectable subtitle track tagged deu");
    const duplicate = file("duplicate.mp4");
    await addMp4CaptionTracks({ input: labeled, outputLocation: duplicate, tracks: ["jpn.srt", "eng.srt"].map(name =>
      ({ captionsFile: file(name), language: "jpn" })) });
    expect(() => run(process.execPath, [cliPath, "remove-captions", duplicate, "--language", "jpn", "--out", output, "--force"]))
      .toThrow("Multiple subtitle tracks tagged jpn (0, 1); choose one with --track");
    expect(await readFile(output)).toEqual(committed);
    remove("--force", "--track", "0");
    expect(languages()).toEqual(["eng", "fra"]);
    expect(inspect(output).streams.filter((t: { codec_type: string }) => t.codec_type === "subtitle")
      .map((t: { disposition: { default: number } }) => t.disposition.default)).toEqual([1, 0]);
    remove("--force", "--all");
    expect(languages()).toEqual([]);
    expect(inspect(output)).toEqual(inspect(labeled));
    expect(await readFile(input)).toEqual(originalBytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);
