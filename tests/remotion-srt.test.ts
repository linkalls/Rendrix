import { expect, test } from "bun:test";
import { parseSrt } from "../packages/rendrix/src/remotion-captions";
import { parseSrt as parseNativeSrt } from "../packages/rendrix/src/timeline";

const timing = "00:00:01,000 --> 00:00:02,000";
const solid = "00:00:02.050 --> 00:00:03.000 X1:0 X2:10";
const cue = (startMs: number, endMs: number, text: string) => ({
  startMs, endMs, text, timestampMs: startMs + (endMs - startMs) / 2, confidence: 1,
});

test("scoped SRT matches pinned reference for line endings, dot times and coordinates", () => {
  const input = "1\n" + timing + "\n<b>字幕</b>\nSecond   \n\n2\n" + solid + "\n続き";
  const captions = [cue(1000, 2000, "<b>字幕</b>\nSecond"), cue(2050, 3000, "続き")];
  for (const newline of ["\n", "\r\n", "\r"]) {
    expect(parseSrt({input: "\uFEFF" + input.replaceAll("\n", newline)})).toEqual({captions});
  }
});

test("scoped SRT recovers from broken headers and adjacent numbered cues", () => {
  expect(parseSrt({input: "0\nnot a timestamp\nDiscard\n\n1\n" + timing + "\nFirst\n2\n" + solid + "\nSecond"}))
    .toEqual({captions: [cue(1000, 2000, "First"), cue(2050, 3000, "Second")]});
  expect(parseSrt({input: "1\n" + timing})).toEqual({captions: [cue(1000, 2000, "")]});
});

test("numberless scoped cues work, invalid times are discarded, and validation stays opt-in", () => {
  expect(parseSrt({input: timing + "\nPlain"})).toEqual({captions: [cue(1000, 2000, "Plain")]});
  expect(parseSrt({input: "1\n00:00:02,000 --> 00:00:01,000\nBad\n\n2\n" + timing + "\nGood"}))
    .toEqual({captions: [cue(1000, 2000, "Good")]});
  expect(() => parseSrt({input: timing + "\nPlain", strict: true})).toThrow("SRT cue 1, line 1");
  expect(() => parseNativeSrt("2\n" + solid + "\nSecond")).toThrow();
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped SRT import selects the expected frames in the native CLI", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "rendrix-srt-"));
  try {
    const entry = join(dir, "entry.jsx");
    const raw = join(dir, "frames.rgba");
    const mp4 = join(dir, "clip.mp4");
    const input = "1\nbroken\nIgnore\n\n2\n00:00:00.100 --> 00:00:00.300 X1:0\nActive";
    await Bun.write(entry, `
      import { Composition, registerRoot, AbsoluteFill, useCurrentFrame } from "remotion";
      import { parseSrt } from "@remotion/captions";
      const { captions } = parseSrt({ input: ${JSON.stringify(input)} });
      const Scene = () => {
        const ms = useCurrentFrame() * 100;
        return <AbsoluteFill style={{ backgroundColor: captions.some(c => c.startMs <= ms && ms < c.endMs) ? "#ff0000" : "#0000ff" }} />;
      };
      registerRoot(() => <Composition id="Srt" component={Scene} width={16} height={16} fps={10} durationInFrames={4} />);
    `);
    const cmd = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", entry,
      "--remotion-entry", "--composition", "Srt", "--renderer", "cpu", "--out", mp4, "--raw-frames", raw]);
    if (cmd.exitCode !== 0) throw new Error(cmd.stderr.toString());
    const frames = new Uint8Array(await Bun.file(raw).arrayBuffer());
    expect(frames.length).toBe(4 * 16 * 16 * 4);
    const colors = [ [0,0,255,255], [255,0,0,255], [255,0,0,255], [0,0,255,255] ];
    expect(colors.map((_, i) => [...frames.slice(i * 1024, i * 1024 + 4)])).toEqual(colors);
    expect((await Bun.file(mp4).arrayBuffer()).byteLength).toBeGreaterThan(128);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
