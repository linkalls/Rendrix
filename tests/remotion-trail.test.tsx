import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AudioClip, frameData, frameHtml, Sequence, Series, useCurrentFrame, VideoClip } from "../packages/rendrix/src/index";
import { Trail } from "../packages/rendrix/src/remotion-trail";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { render } from "../packages/rendrix/src/render";

const config = { fps: 30, width: 48, height: 16, durationInFrames: 5 };
const FrameMarker = () => <span data-sample={useCurrentFrame()} />;
const samples = (html: string) => Array.from(html.matchAll(/data-sample="([^"]+)"/g), match => Number(match[1]));

test("Trail layers step by fractional local frames, oldest first, without disturbing the following scene", () => {
  const scene = () => <>
    <Trail layers={4} lagInFrames={0.5} trailOpacity={0.8}>
      <Sequence from={0} layout="none"><FrameMarker /></Sequence>
    </Trail>
    <FrameMarker />
  </>;
  const middle = frameHtml(scene, config, 2);
  expect(samples(middle)).toEqual([0.5, 1, 1.5, 2, 2]);
  const alpha = Array.from(middle.matchAll(/opacity:([\d.]+)/g), m => Number(m[1]));
  expect(alpha).toHaveLength(3);
  for (const [i, expected] of [0.2, 0.4, 0.6].entries()) expect(alpha[i]).toBeCloseTo(expected, 12);
  expect(samples(frameHtml(scene, config, 0))).toEqual([0, 0, 0, 0, 0]);
  expect(samples(frameHtml(() => <Sequence from={1} durationInFrames={3} layout="none">
    <Trail layers={3} lagInFrames={.5} trailOpacity={1}><FrameMarker /></Trail>
  </Sequence>, config, 2))).toEqual([0, .5, 1]);
  expect(samples(frameHtml(() => <Trail layers={4} lagInFrames={-.5} trailOpacity={1}>
    <FrameMarker />
  </Trail>, config, 3))).toEqual([4, 4, 3.5, 3]);
});

test("Trail does not duplicate sound and rejects unbounded layers or animated media", () => {
  const scene = () => <Trail layers={4} lagInFrames={.5} trailOpacity={1}>
    <AudioClip src="local-tone.wav" durationInFrames={5} />
    <FrameMarker />
  </Trail>;
  const { audio } = frameData(scene, config, 2);
  expect(audio).toHaveLength(1);
  expect(audio[0]).toMatchObject({ src: "local-tone.wav", frame: 2 });
  for (const layers of [0, 1]) {
    const html = frameHtml(() => <Trail layers={layers} lagInFrames={1} trailOpacity={1}><FrameMarker /></Trail>, config, 2);
    expect(samples(html)).toEqual([2]);
  }
  for (const layers of [-2, 1.5, 129]) {
    expect(() => frameHtml(() => <Trail layers={layers} lagInFrames={1} trailOpacity={1} />, config, 2)).toThrow("Trail layers");
  }
  expect(() => frameHtml(() => <Trail layers={128} lagInFrames={1} trailOpacity={1}>
    <Trail layers={3} lagInFrames={1} trailOpacity={1} />
  </Trail>, config, 2)).toThrow("256 visual samples");
  expect(() => frameHtml(() => <Trail layers={3} lagInFrames={.5} trailOpacity={0.8}>
    <VideoClip src="local.mp4" durationInFrames={5} />
  </Trail>, config, 2)).toThrow("Trail currently supports graphics, text and static images");
  expect(() => frameHtml(() => <Trail layers={3} lagInFrames={.5} trailOpacity={0.8}>
    <Series><Series.Sequence durationInFrames={3} playbackRate={2}><FrameMarker /></Series.Sequence></Series>
  </Trail>, config, 2)).toThrow("Series with fractional item boundaries");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Trail paints current and fractional historical positions in a CPU export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-trail-"));
  const input = join(dir, "entry.jsx");
  try {
    await Bun.write(input, `
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      import {Trail} from "@remotion/motion-blur";
      function Box() {
        return <div style={{position:"absolute",left:8*useCurrentFrame(),top:4,width:3,height:8,background:"#fff"}} />;
      }
      function Scene() {
        return <AbsoluteFill style={{background:"#000"}}><Trail layers={4} lagInFrames={.5} trailOpacity={1}><Box /></Trail></AbsoluteFill>;
      }
      registerRoot(() => <Composition id="MotionTrail" component={Scene} fps={30} width={48} height={16} durationInFrames={5}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const rawFrames = join(dir, "trail.rgba");
    const result = await render({ input, remotionEntry: true, renderer: "cpu", out: join(dir, "trail.mp4"), rawFrames });
    expect(result).toMatchObject({ backend: "cpu", frames: 5 });
    const image = await readFile(rawFrames);
    const color = (frame: number, x: number) => [...image.subarray(((frame * 16 + 7) * 48 + x) * 4, ((frame * 16 + 7) * 48 + x) * 4 + 4)];
    expect(color(0, 1)).toEqual([255, 255, 255, 255]);
    expect(color(2, 1)).toEqual([0, 0, 0, 255]); // no paint from the zero-opacity oldest copy
    for (const [x, expected] of [[5, 64], [9, 128], [13, 191], [17, 255]]) {
      const [r, g, b, a] = color(2, x);
      expect(Math.abs(r - expected)).toBeLessThanOrEqual(2);
      expect([g, b, a]).toEqual([r, r, 255]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);
