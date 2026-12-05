import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseSrt } from "../packages/rendrix/src/remotion-captions";
import { render } from "../packages/rendrix/src/render";

const fixture = "\uFEFF\r\n23\r\n0:00:00.050\t-->\t0:00:00,100 X1:5 Y2:99 align:start\r\n  日本語字幕\r\nsecond line   \r\n  \r\n77\r\n00:00:00,100 --> 00:00:00,100\r\nZero length";

test("scoped SRT strict parsing accepts BOM, timing settings, and adjacent cue boundaries", () => {
  expect(parseSrt({ input: fixture, strict: true }).captions).toEqual([
    { startMs: 50, endMs: 100, text: "  日本語字幕\nsecond line", timestampMs: 75, confidence: 1 },
    { startMs: 100, endMs: 100, text: "Zero length", timestampMs: 100, confidence: 1 },
  ]);
  expect(parseSrt({ input: "00:00:00,000 --> 00:00:01,000\nlegacy unnumbered cue" }).captions).toHaveLength(1);
});

test("strict SRT errors identify the failing cue and line", () => {
  let cases = [
    ["\nno index\n00:00:00,000 --> 00:00:00,040\nx", "cue 1, line 2: expected a numeric"],
    ["1\n00:60:00,000 --> 00:00:00,040\nx", "cue 1, line 2: invalid timestamp"],
    ["1\n00:00:00,000 --> 00:00:00,040bad\nx", "cue 1, line 2: invalid timestamp"],
    ["1\n00:00:00,041 --> 00:00:00,040\nx", "cue 1, line 2: end must not be earlier"],
    ["1\n00:00:00,000 --> 00:00:00,040 bad-setting\nx", "cue 1, line 2: unexpected cue setting"],
    ["1\n00:00:00,000 --> 00:00:00,040\n\n", "cue 1, line 3: expected cue text"],
    ["1\n9007199254740992:00:00,000 --> 00:00:00,040\nx", "cue 1, line 2: timestamp exceeds"],
    ["1\n00:00:00,000 --> 00:00:00,040\nfirst\n\njunk", "cue 2, line 5: expected a numeric"],
    ["\ufeff\n ", "no timed captions"],
  ];
  for (const [input, message] of cases) {
    expect(() => parseSrt({ input, strict: true })).toThrow(message);
  }
});

const engine = process.env.RENDRIX_ENGINE;
test.skipIf(!engine)("scoped strict SRT drives the correct actual MP4 frames", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-strict-srt-"));
  try {
    const input = join(dir, "entry.tsx");
    const out = join(dir, "out.mp4");
    const rawFrames = join(dir, "frames.rgba");
    await Bun.write(input, [
      'import {Composition, registerRoot, useCurrentFrame} from "remotion";',
      'import {parseSrt} from "@remotion/captions";',
      'const {captions} = parseSrt({input:' + JSON.stringify(fixture) + ',strict:true});',
      'function Scene() {const ms = useCurrentFrame() * 50;',
      'const cue = captions.find(c => c.startMs <= ms && ms < c.endMs);',
      'return <div style={{width:32,height:32,background:cue?.text.includes("日本語字幕")?"#00cc00":"#cc0000"}} />;}',
      'registerRoot(() => <Composition id="Srt" component={Scene} width={32} height={32} fps={20} durationInFrames={3} />);',
    ].join("\n"));
    const result = await render({ input, out, rawFrames, renderer: "cpu", engine, remotionEntry: true });
    expect(result.probe.streams[0].nb_read_frames).toBe("3");
    const raw = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
    const at = (i: number) => Array.from(raw.subarray(i * 32 * 32 * 4, i * 32 * 32 * 4 + 4));
    expect([at(0), at(1), at(2)]).toEqual([[204,0,0,255], [0,204,0,255], [204,0,0,255]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
