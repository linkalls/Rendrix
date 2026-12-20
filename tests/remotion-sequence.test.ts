import { expect, test } from "bun:test";
import { createElement } from "react";
import { frameHtml, Sequence } from "rendrix";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/sequence.jsx", import.meta.url));
const remotionEntry = true;

test("the bare-import trim clock still lists the composition duration", async () => {
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "TrimClock", folder: [], width: 64, height: 48, fps: 12, durationInFrames: 6 },
  ]);
});

if (process.env.RENDRIX_ENGINE) test("native sequence trim preserves mount ranges and cascades child frame offsets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-"));
  try {
    const raw = join(dir, "sequence.rgba"), out = join(dir, "sequence.mp4");
    await render({ input, remotionEntry, renderer: "cpu", out, rawFrames: raw });
    const bytes = await readFile(raw), stride = 64 * 48 * 4;
    const expected = [
      [255, 255, 255, 255], [0, 0, 255, 255], [0, 255, 0, 255], [255, 0, 0, 255],
      [0, 0, 0, 255], [0, 0, 0, 255],
    ];
    expect(bytes.length).toBe(stride * expected.length);
    for (const [i, color] of expected.entries()) {
      const pixel = i * stride + (24 * 64 + 32) * 4;
      expect([...bytes.subarray(pixel, pixel + 4)]).toEqual(color);
    }
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

if (process.env.RENDRIX_ENGINE) test("native Sequence applies class and box styling with scoped child dimensions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-layout-"));
  try {
    const out = join(dir, "layout.mp4"), raw = join(dir, "layout.rgba");
    const styled = fileURLToPath(new URL("./fixtures/remotion-scope/sequence-layout.jsx", import.meta.url));
    const result = await render({ input: styled, remotionEntry, renderer: "cpu", out, rawFrames: raw });
    expect(result.probe.streams[0].nb_read_frames).toBe("4");
    const bytes = await readFile(raw);
    const at = (frame: number, x: number, y: number) => {
      const offset = ((frame * 48 + y) * 64 + x) * 4;
      return [...bytes.subarray(offset, offset + 4)];
    };
    expect(at(0, 31, 12)).toEqual([0, 0, 0, 255]);
    expect(at(1, 13, 11)).toEqual([255, 0, 255, 255]);
    expect(at(2, 13, 11)).toEqual([0, 255, 0, 255]);
    expect(at(2, 31, 12)).toEqual([255, 0, 0, 255]); // beyond width prop, inside style width
    expect(at(2, 34, 12)).toEqual([0, 0, 0, 255]);
    expect(at(2, 20, 27)).toEqual([255, 0, 0, 255]); // inner layout="none" adds no box
    expect(at(2, 20, 28)).toEqual([0, 0, 0, 255]);
    expect(at(3, 31, 12)).toEqual([0, 0, 0, 255]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

if (process.env.RENDRIX_ENGINE) test("Sequence freeze holds a nested visual clock and null resumes the trimmed clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-freeze-"));
  try {
    const out = join(dir, "freeze.mp4"), raw = join(dir, "freeze.rgba");
    const frozen = fileURLToPath(new URL("./fixtures/remotion-scope/sequence-freeze.jsx", import.meta.url));
    const result = await render({ input: frozen, remotionEntry, renderer: "cpu", out, rawFrames: raw });
    expect(result.probe.streams[0].nb_read_frames).toBe("5");
    const bytes = await readFile(raw);
    const at = (f: number, x: number) => {
      const offset = ((f * 16 + 6) * 32 + x) * 4;
      return [...bytes.subarray(offset, offset + 4)];
    };
    const rgb = {
      black: [0, 0, 0, 255], white: [255, 255, 255, 255], red: [255, 0, 0, 255],
      green: [0, 255, 0, 255], blue: [0, 0, 255, 255],
    };
    expect(Array.from({length: 5}, (_, f) => at(f, 6))).toEqual([rgb.black, rgb.red, rgb.red, rgb.blue, rgb.black]);
    expect(Array.from({length: 5}, (_, f) => at(f, 22))).toEqual([rgb.white, rgb.blue, rgb.green, rgb.red, rgb.white]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

if (process.env.RENDRIX_ENGINE) test("Sequence loop replays trimmed frames and stops with its parent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-loop-"));
  try {
    const out = join(dir, "loop.mp4"), raw = join(dir, "loop.rgba");
    const looped = fileURLToPath(new URL("./fixtures/remotion-scope/sequence-loop.jsx", import.meta.url));
    const result = await render({ input: looped, remotionEntry, renderer: "cpu", out, rawFrames: raw });
    expect(result.probe.streams[0].nb_read_frames).toBe("9");
    const bytes = await readFile(raw);
    const at = (f: number) => [...bytes.subarray(f * 32 * 16 * 4, f * 32 * 16 * 4 + 4)];
    const black = [0, 0, 0, 255], red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255];
    expect(Array.from({length: 9}, (_, f) => at(f))).toEqual([black, black, red, green, blue, red, green, blue, black]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);


if (process.env.RENDRIX_ENGINE) test("hidden Sequence resumes its trimmed clock without shifting sibling pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-hidden-"));
  try {
    const entry = join(dir, "entry.jsx"), out = join(dir, "hidden.mp4"), rawFrames = join(dir, "hidden.rgba");
    await Bun.write(entry, `import React from "react";
import { AbsoluteFill, Composition, Sequence, useCurrentFrame, registerRoot } from "remotion";
function Child() {
  const frame = useCurrentFrame();
  const color = frame === 1 ? "#ff0000" : frame === 3 ? "#0000ff" : "#ffff00";
  return <div style={{position:"absolute",left:0,top:0,width:8,height:8,backgroundColor:color}} />;
}
function Scene() {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{backgroundColor: "#000000"}}>
    <Sequence from={1} durationInFrames={3} trimBefore={1} hidden={frame === 2}><Child /></Sequence>
    <Sequence from={2} durationInFrames={2} layout="none">
      <div style={{position:"absolute",left:8,top:0,width:8,height:8,backgroundColor:"#00ff00"}} />
    </Sequence>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Hidden" component={Scene} width={16} height={8} fps={5} durationInFrames={5} />);
`);
    const result = await render({ input: entry, remotionEntry, renderer: "cpu", out, rawFrames });
    expect(result.probe.streams[0].nb_read_frames).toBe("5");
    const bytes = await readFile(rawFrames);
    const pix = (f: number, x: number) => {
      const offset = ((f * 8 + 2) * 16 + x) * 4;
      return [...bytes.subarray(offset, offset + 4)];
    };
    const black = [0, 0, 0, 255], red = [255, 0, 0, 255], blue = [0, 0, 255, 255], green = [0, 255, 0, 255];
    expect(Array.from({length: 5}, (_, f) => pix(f, 2))).toEqual([black, red, black, blue, black]);
    expect(Array.from({length: 5}, (_, f) => pix(f, 10))).toEqual([black, black, green, green, black]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 25000);

test("Track preflight reports definite invalid timing and layout props", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-track-preflight-"));
  try {
    const entry = join(dir, "entry.tsx");
    await Bun.write(entry, [
      'import { Track as T } from "remotion";',
      'import * as R from "remotion";',
      'const a = <T from={0.5} />;',
      'const b = <R.Track playbackRate={0} />;',
      'const c = <T loop />;',
      'const d = <T cropTop={0.2} />;',
      'const e = <R.Track style={{width: 100}} />;',
      'const f = <T from={-2} loop durationInFrames={3} hidden />;',
      'const g = <R.Track loop {...dynamicProps} />;',
      'const validSize = <T width={8} height={2} />;',
      'const badSize = <T width={0} height="2" />;',
      'const local = (T: any) => <T cropTop={0.2} />;',
    ].join("\n"));
    const { checkCompatibility } = await import("../packages/rendrix/src/check-compatibility");
    expect((await checkCompatibility(entry)).issues.map(issue => issue.api)).toEqual([
      "remotion:Track.from", "remotion:Track.playbackRate", "remotion:Track.loop",
      "remotion:Track.cropTop", "remotion:Track.style", "remotion:Track.width", "remotion:Track.height",
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

if (process.env.RENDRIX_ENGINE) test("scoped Track preserves its child clock and hides without a layout box", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-track-"));
  try {
    const entry = join(dir, "entry.jsx"), out = join(dir, "track.mp4"), rawFrames = join(dir, "track.rgba");
    await Bun.write(entry, `
      import React from "react";
      import { AbsoluteFill, Composition, Track, useCurrentFrame, useVideoConfig, registerRoot } from "remotion";
      function Child() {
        const f = useCurrentFrame();
        const { width, height } = useVideoConfig();
        return <div style={{position:"absolute", left:width, top:height, width:4, height:4,
          backgroundColor: f === 2 ? "#ff0000" : f === 6 ? "#0000ff" : "#00ff00"}} />;
      }
      function Scene() {
        const f = useCurrentFrame();
        return <AbsoluteFill style={{backgroundColor:"#000000"}}>
          <Track name="Markers" showInTimeline={false} from={1} trimBefore={2} durationInFrames={6}
            playbackRate={2} width={8} height={2} hidden={f===2}><Child /></Track>
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id="Track" component={Scene} width={16} height={8} fps={5} durationInFrames={6} />);
    `);
    const { checkCompatibility } = await import("../packages/rendrix/src/check-compatibility");
    expect((await checkCompatibility(entry)).issues).toEqual([]);
    const result = await render({ input:entry, remotionEntry, renderer:"cpu", out, rawFrames });
    expect(result.probe.streams[0].nb_read_frames).toBe("6");
    const bytes = await readFile(rawFrames);
    const at = (f: number, x: number) => {
      const i = ((f * 8 + 3) * 16 + x) * 4;
      return [...bytes.subarray(i, i + 4)];
    };
    const black = [0,0,0,255], red = [255,0,0,255], blue = [0,0,255,255];
    expect(Array.from({length:6}, (_, f) => at(f,9))).toEqual([black,red,black,blue,black,black]);
    expect(Array.from({length:6}, (_, f) => at(f,2))).toEqual(Array(6).fill(black));
  } finally { await rm(dir, { recursive:true, force:true }); }
}, 25000);

test("Sequence loop requires a finite range and validates speed", () => {
  const config = { width: 32, height: 16, fps: 12, durationInFrames: 9 };
  expect(() => frameHtml(() => createElement(Sequence, { loop: true }), config, 1)).toThrow("finite durationInFrames");
  expect(() => frameHtml(() => createElement(Sequence, { loop: true, durationInFrames: 3, playbackRate: 0 }), config, 1))
    .toThrow("playbackRate must be positive and finite");
});

test("Sequence crop accepts unit ratios on an existing box and rejects ambiguous clipping", () => {
  const config = { width: 48, height: 32, fps: 10, durationInFrames: 1 };
  const html = (props: Parameters<typeof Sequence>[0]) => frameHtml(() => createElement(Sequence, props, "content"), config, 0);
  expect(html({ cropLeft: 0.25, cropRight: 0.5, cropTop: 0.125, cropBottom: 0.25 }))
    .toContain("clip-path:polygon(25% 12.5%, 50% 12.5%, 50% 75%, 25% 75%)");
  expect(html({ layout: "none", cropLeft: 0 })).toContain("content");
  expect(() => html({ layout: "none", cropLeft: 0.1 })).toThrow("crop requires");
  expect(() => html({ cropLeft: -0.01 })).toThrow("crop ratios");
  expect(() => html({ cropTop: Infinity })).toThrow("crop ratios");
  expect(() => html({ cropBottom: 1.01 })).toThrow("crop ratios");
  expect(() => html({ cropRight: 0.1, style: { clipPath: "circle(50%)" } })).toThrow("inline clipPath");
});

if (process.env.RENDRIX_ENGINE) test("animated Sequence crop clips pixels without relayout or clipping siblings", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-crop-"));
  try {
    const rawFrames = join(dir, "crop.rgba"), out = join(dir, "crop.mp4");
    const input = fileURLToPath(new URL("./fixtures/remotion-scope/sequence-crop.jsx", import.meta.url));
    const result = await render({ input, remotionEntry, renderer: "cpu", out, rawFrames });
    expect(result.probe.streams[0].nb_read_frames).toBe("4");
    const bytes = await readFile(rawFrames);
    expect(bytes.length).toBe(4 * 64 * 48 * 4);
    const black = [0, 0, 0, 255], red = [255, 0, 0, 255], white = [255, 255, 255, 255], green = [0, 255, 0, 255];
    const visible = [[8, 8, 48, 32], [18, 14, 43, 26], [38, 8, 38, 32], [8, 8, 48, 20]];
    const inside = (x: number, y: number, [l, t, r, b]: number[]) => x >= l && y >= t && x < r && y < b;
    for (let f = 0; f < 4; f++) for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
      const color = inside(x, y, [54, 10, 62, 18]) ? green
        : inside(x, y, visible[f]) ? inside(x, y, [26, 18, 30, 22]) ? white : red : black;
      const pos = ((f * 48 + y) * 64 + x) * 4;
      expect([...bytes.subarray(pos, pos + 4)]).toEqual(color);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);
