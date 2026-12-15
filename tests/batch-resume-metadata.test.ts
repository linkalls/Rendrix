import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./composition-fixture.tsx", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const run = (args: string[]) => Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
const hasMediaTools = [ffmpeg, ffprobe].every(tool => Boolean(Bun.which(tool)));

test.skipIf(!hasMediaTools)("batch verified resume rejects chapters or subtitles removed from the request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-removed-metadata-"));
  try {
    const args = [process.execPath, cli, "render-batch", input, "--out-dir", dir, "--composition", "Detail", "--renderer", "cpu", "--dry-run"];
    const plan = run(args);
    if (plan.exitCode !== 0) throw new Error(plan.stderr.toString());
    const [{ out, frames, fps, dimensions }] = JSON.parse(plan.stdout.toString()).plan;
    const clean = join(dir, "plain.mp4");
    const chapter = join(dir, "chapters.ffmeta");
    const captions = join(dir, "captions.srt");
    const title = "Previously embedded";
    await writeFile(chapter, ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=" + Math.round(frames * 1000 / fps) + "\ntitle=" + title + "\n");
    await writeFile(captions, "1\n00:00:00,000 --> 00:00:00,080\n以前の字幕\n");
    const make = (...command: string[]) => {
      const result = run([ffmpeg, "-v", "error", "-y", ...command]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    make("-f", "lavfi", "-i", "color=black:s=" + dimensions.width + "x" + dimensions.height + ":r=" + fps,
      "-frames:v", String(frames), "-c:v", "libx264", "-pix_fmt", "yuv420p", clean);
    const verify = (...manifests: string[]) => run([...args, "--skip-existing", "--verify-existing", ...manifests]);
    await writeFile(out, await readFile(clean));
    const accepted = verify();
    if (accepted.exitCode !== 0) throw new Error(accepted.stderr.toString());
    expect(JSON.parse(accepted.stdout.toString()).plan[0].verification).toBe("mp4-packets");

    const chapterManifest = join(dir, "chapters.json"), captionManifest = join(dir, "captions.json");
    await writeFile(chapterManifest, JSON.stringify([{ id: "Detail", chapters: [{ startFrame: 0, title }] }]));
    await writeFile(captionManifest, JSON.stringify([{ id: "Detail", tracks: [{ file: "captions.srt", language: "jpn" }] }]));
    for (const [extra, flag, manifest, error] of [
      [["-i", chapter, "-map", "0:v", "-map_chapters", "1", "-c:v", "copy"], "--chapter-manifest", chapterManifest, "Unexpected chapters"],
      [["-i", captions, "-map", "0:v", "-map", "1:s", "-c:v", "copy", "-c:s", "mov_text",
        "-metadata:s:s:0", "language=jpn", "-disposition:s:0", "default"], "--caption-manifest", captionManifest, "Unexpected subtitle tracks"],
    ] as const) {
      make("-i", clean, ...extra, out);
      const before = await readFile(out);
      const matching = verify(flag, manifest);
      if (matching.exitCode !== 0) throw new Error(matching.stderr.toString());
      expect(JSON.parse(matching.stdout.toString()).plan[0].verification).toBe("mp4-packets");
      const refused = verify();
      expect(refused.exitCode).not.toBe(0);
      expect(refused.stderr.toString()).toContain(error);
      expect(await readFile(out)).toEqual(before);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
