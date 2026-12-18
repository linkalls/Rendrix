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
      "--replace-track", "1", "--language", "fra", "--force"]);
    expect(stream(output, 0)).toBe(stream(input, 0));
    expect(stream(output, 1)).toContain("修正版の字幕");
    expect(inspect(output).streams.filter((track: { codec_type: string }) => track.codec_type === "subtitle")[1]?.tags?.language).toBe("fra");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25_000);
