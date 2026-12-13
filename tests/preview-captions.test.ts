import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withPreviewServer } from "rendrix/player";
import { previewCaptionTrack, readPreviewCaptions } from "../packages/rendrix/src/preview-captions";

test("preview captions clip to the authored frame range and sort without interpreting tags", () => {
  const cues = [
    { startMs: 3001, endMs: 3300, text: "範囲の後" },
    { startMs: 2754, endMs: 3200, text: "終わり" },
    { startMs: 900, endMs: 1040, text: "推古朝 <b> & 記号\n二行目" },
    { startMs: 1000, endMs: 1033, text: "範囲の前" },
  ];
  // Frame 30 at 29 fps starts at about 1034.483 ms. 52 more frames
  // last about 1793.103 ms; a cue crossing either boundary is clipped.
  expect(previewCaptionTrack(cues, 29, 30, 52)).toBe(
    "WEBVTT\n\n00:00:00.000 --> 00:00:00.006\n推古朝 &lt;b&gt; &amp; 記号\n二行目\n\n" +
    "00:00:01.720 --> 00:00:01.793\n終わり\n\n");
  expect(previewCaptionTrack(cues, 24, 480, 12)).toBe("WEBVTT\n\n");
  expect(() => previewCaptionTrack(cues, 0, 1, 4)).toThrow("Invalid preview caption frame range");
});

test("read either local UTF-8 caption format and reject malformed or oversized input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-captions-"));
  try {
    const srt = join(dir, "推古朝.srt");
    const vtt = join(dir, "字幕.VTT");
    await Bun.write(srt, "\uFEFF1\r\n00:00:00,800 --> 00:00:01,700\r\n推古朝\r\n");
    await Bun.write(vtt, "WEBVTT\n\n00:00.800 --> 00:01.700\n推古朝\n");
    for (const path of [srt, vtt]) {
      expect(await readPreviewCaptions(path)).toEqual([{ startMs: 800, endMs: 1700, text: "推古朝" }]);
    }
    await Bun.write(vtt, "WEBVTT\n\nSTYLE\n::cue { color: lime }");
    await expect(readPreviewCaptions(vtt)).rejects.toThrow("style and region");
    await Bun.write(srt, new Uint8Array([0xfc, 0xfe]));
    await expect(readPreviewCaptions(srt)).rejects.toThrow("valid UTF-8");
    await Bun.write(srt, "x".repeat(1024 * 1024 + 1));
    await expect(readPreviewCaptions(srt)).rejects.toThrow("at most 1 MiB");
    await expect(readPreviewCaptions("https://example.invalid/subs.srt")).rejects.toThrow("local file path");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("caption flags require one audio preview and reject malformed captions before loading the entry", async () => {
  const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
  for (const [args, message] of [
    [["preview", "not-read.tsx", "--captions", "none.srt"], "requires audio preview mode"],
    [["render", "not-read.tsx", "--captions", "none.srt"], "requires audio preview mode"],
    [["preview", "not-read.tsx", "--audio", "--captions", "a.srt", "--captions", "b.vtt"], "Pass --captions only once"],
  ] as const) {
    const result = Bun.spawnSync([process.execPath, cli, ...args]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(message);
  }
  await expect(withPreviewServer({ input: "not-read.tsx", captionsFile: "not-read.srt" }, async () => {}))
    .rejects.toThrow("Captions require audio preview mode");
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-bad-captions-"));
  try {
    const captionsFile = join(dir, "bad.vtt");
    await Bun.write(captionsFile, "not WebVTT");
    await expect(withPreviewServer({ input: "not-read.tsx", audio: true, captionsFile }, async () => {}))
      .rejects.toThrow("Invalid WebVTT header");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
