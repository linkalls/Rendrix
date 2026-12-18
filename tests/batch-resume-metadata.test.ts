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

test.skipIf(!hasMediaTools)("batch resume verifies the codec and resolved rate of actual MP4 sound", async () => {
  const dir = await mkdtemp(fileURLToPath(new URL(".resume-audio-", import.meta.url)));
  try {
    const fixture = join(dir, "audio-case.tsx");
    const lib = new URL("../packages/rendrix/src/index.tsx", import.meta.url).href;
    await writeFile(fixture, `import { Composition } from ${JSON.stringify(lib)};
      export function root() { return <Composition id="Review" component={() => null}
        width={96} height={64} fps={25} durationInFrames={10}
        calculateMetadata={() => ({defaultSampleRate: 44100})} />; }`);
    const args = [process.execPath, cli, "render-batch", fixture, "--out-dir", dir, "--renderer", "cpu", "--dry-run"];
    const plan = run(args);
    if (plan.exitCode !== 0) throw new Error(plan.stderr.toString());
    const [{out}] = JSON.parse(plan.stdout.toString()).plan;

    for (const [codec, rate, tracks, error] of [
      ["aac", 44100, 1, undefined],
      ["aac", 48000, 1, "Expected AAC audio at 44100 Hz"],
      ["ac3", 44100, 1, "found ac3 at 44100 Hz"],
      ["aac", 44100, 2, "Expected at most one audio stream"],
    ] as const) {
      const result = run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=96x64:r=25:d=0.4",
        "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=${rate}:duration=0.4`,
        "-map", "0:v", "-map", "1:a", ...(tracks === 2 ? ["-map", "1:a"] : []),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", codec, out]);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      const bytes = await readFile(out);
      const verify = run([...args, "--skip-existing", "--verify-existing"]);
      if (error === undefined) {
        if (verify.exitCode !== 0) throw new Error(verify.stderr.toString());
        expect(JSON.parse(verify.stdout.toString()).plan[0].verification).toBe("mp4-packets");
      } else {
        expect(verify.exitCode).not.toBe(0);
        expect(verify.stderr.toString()).toContain(error);
        expect(await readFile(out)).toEqual(bytes);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!hasMediaTools)("batch deep verification rejects an undecodable packet without overwriting the MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-resume-decode-"));
  try {
    const args = [process.execPath, cli, "render-batch", input, "--out-dir", dir, "--composition", "Detail", "--renderer", "cpu"];
    const plan = run([...args, "--dry-run"]);
    if (plan.exitCode !== 0) throw new Error(plan.stderr.toString());
    const [{ out, frames, fps, dimensions }] = JSON.parse(plan.stdout.toString()).plan;
    const encode = run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=" + dimensions.width + "x" + dimensions.height + ":r=" + fps,
      "-frames:v", String(frames), "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", out]);
    if (encode.exitCode !== 0) throw new Error(encode.stderr.toString());
    const verify = [...args, "--skip-existing", "--verify-existing"];
    const valid = run([...verify, "--verify-decode"]);
    if (valid.exitCode !== 0) throw new Error(valid.stderr.toString());
    expect(JSON.parse(valid.stdout.toString()).skipped[0].verification).toBe("mp4-decoded");

    const missingFlag = run([...args, "--skip-existing", "--verify-decode"]);
    expect(missingFlag.exitCode).not.toBe(0);
    expect(missingFlag.stderr.toString()).toContain("--verify-decode requires --verify-existing");

    const probe = run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_packets", "-show_entries", "packet=pos,size", "-of", "json", out]);
    if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
    const packets = JSON.parse(probe.stdout.toString()).packets;
    expect(packets.length).toBeGreaterThan(1);
    const { pos, size } = packets.at(-1);
    const damaged = await readFile(out);
    // Leave the NAL length and initial slice header bytes parseable. The
    // demuxer can still report the exact clock, but the picture won't decode.
    expect(Number(size)).toBeGreaterThan(12);
    damaged.fill(0, Number(pos) + 12, Number(pos) + Number(size));
    await writeFile(out, damaged);
    const packetOnly = run([...verify, "--dry-run"]);
    if (packetOnly.exitCode !== 0) throw new Error(packetOnly.stderr.toString());
    expect(JSON.parse(packetOnly.stdout.toString()).plan[0].verification).toBe("mp4-packets");
    const rejected = run([...verify, "--verify-decode", "--dry-run"]);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr.toString()).toContain("Existing MP4 decode check");
    expect(await readFile(out)).toEqual(damaged);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
