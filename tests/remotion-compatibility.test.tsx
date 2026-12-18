import { expect, test } from "bun:test";
import { Easing as referenceEasing, interpolate as referenceInterpolate,
  measureSpring as referenceMeasureSpring, spring as referenceSpring } from "remotion";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remotionInterpolate } from "../packages/rendrix/src/interpolation";
import { selectRoot } from "../packages/rendrix/src/compositions";
import { Easing, frameData, interpolate } from "../packages/rendrix/src/index";
import { withRemotionRoot } from "../packages/rendrix/src/remotion-entry";
import { render, renderStill } from "../packages/rendrix/src/render";
import { measureSpring, remotionEasing, spring } from "../packages/rendrix/src/remotion-spring";
import { createTikTokStyleCaptions, parseSrt, parseVtt, serializeSrt } from "../packages/rendrix/src/remotion-captions";

test("animation adapters support endpoint modes and cubic Bezier easing", () => {
  expect(interpolate(-1, [0,1,2], [10,12,20], { extrapolateLeft: "extend" })).toBe(8);
  expect(interpolate(3, [0,1,2], [10,12,20], { extrapolateRight: "extend" })).toBe(28);
  expect(interpolate(3, [0,1], [10,20], { extrapolate: "identity" })).toBe(3);
  expect(interpolate(3, [0,1], [10,20])).toBe(20);
  expect(Easing.bezier(0, 0, 1, 1)(0.35)).toBeCloseTo(0.35, 7);
  expect(Easing.ease(0.5)).toBeLessThan(0.5);
  expect(() => Easing.bezier(-1, 0, 1, 1)).toThrow();
  const props = { fps: 30, from: 3, to: 9, durationInFrames: 20, delay: 4 };
  expect(spring({ ...props, frame: 3 })).toBe(3);
  expect(spring({ ...props, frame: 25 })).toBe(9);
  expect(spring({ ...props, frame: 3, reverse: true })).toBe(9);
  expect(spring({ ...props, frame: 24, reverse: true })).toBe(3);
  expect(measureSpring({ fps: 30, threshold: 0.001 })).toBeGreaterThan(measureSpring({ fps: 30 }));
  expect(() => measureSpring({ fps: 30, config: { damping: 0 } })).toThrow();
});

test("default scoped interpolation extends exactly like Remotion without changing native clamping", () => {
  const points = [0, 12, 30, 50];
  const stops = [-0.25, 1.75, 0.25, 5];
  for (const frame of [-100, -1, 0, 0.25, 12, 29.999, 30, 49, 50, 50.5, 100]) {
    expect(remotionInterpolate(frame, points, stops)).toBe(referenceInterpolate(frame, points, stops));
    expect(remotionInterpolate(frame, points, stops)).toBe(remotionInterpolate(frame, points, stops, {}));
  }
  expect(interpolate(-1, points, stops)).toBe(stops[0]!);
  expect(interpolate(100, points, stops)).toBe(stops.at(-1)!);
  expect(remotionInterpolate(100, [12], [6])).toBe(6);
  expect(() => remotionInterpolate(NaN, points, stops)).toThrow("finite");
  expect(() => remotionInterpolate(1, [0, 0], [2, 3])).toThrow("increasing");
  expect(() => remotionInterpolate(1, [0, 1], [2, Infinity])).toThrow("finite");
});

test("explicit scoped interpolation reads live easing slots and preserves option precedence", () => {
  const input = [0, 4, 8], output = [0, 16, 32];
  const linear = (progress: number) => progress;
  const quadratic = (progress: number) => progress ** 2;
  const steps = [linear, linear];
  const options = { easing: steps, extrapolateRight: "identity" } as const;
  expect(remotionInterpolate(-1, input, output, options)).toBe(-4);
  expect(remotionInterpolate(10, input, output, options)).toBe(10);
  expect(remotionInterpolate(2, input, output, options)).toBe(8);
  steps[0] = quadratic;
  expect(remotionInterpolate(2, input, output, options)).toBe(4);
  delete steps[1];
  expect(() => remotionInterpolate(2, input, output, options)).toThrow("one easing function per segment");
  steps[1] = linear;
  expect(remotionInterpolate(-1, input, output, { extrapolate: undefined })).toBe(0);
  expect(remotionInterpolate(-1, input, output, { extrapolate: "clamp", extrapolateLeft: "extend" })).toBe(-4);

  const getterCalls: string[] = [];
  const accessorOptions = {
    get posterize() { getterCalls.push("posterize"); return 2; },
    get output() { getterCalls.push("output"); return "linear" as const; },
    get easing() { getterCalls.push("easing"); return steps; },
    get extrapolateRight() { getterCalls.push("right"); return "identity" as const; },
  };
  expect(remotionInterpolate(3, input, output, accessorOptions)).toBe(4);
  expect(getterCalls).toEqual(["posterize", "output", "easing", "right"]);
  const inherited = Object.create({ extrapolate: "identity" }) as { extrapolate?: "identity" };
  expect(remotionInterpolate(-1, input, output, inherited)).toBe(-4);

  let iterations = 0;
  const custom = [linear, quadratic];
  Object.defineProperty(custom, Symbol.iterator, {
    get() {
      iterations++;
      return function* () { yield linear; yield null; };
    },
  });
  expect(() => remotionInterpolate(2, input, output, { easing: custom })).toThrow("one easing function per segment");
  expect(iterations).toBe(1);
  const withoutIterator = [linear, quadratic];
  Object.defineProperty(withoutIterator, Symbol.iterator, { value: undefined });
  expect(remotionInterpolate(6, input, output, { easing: withoutIterator })).toBe(20);
});

test("scoped spring matches Remotion's critical response at higher damping", () => {
  for (const config of [{ damping: 40 }, { damping: 90, stiffness: 120, mass: 2 }, { stiffness: 4 }]) {
    for (const fps of [24, 30, 59]) {
      for (const frame of [0, 1, 3.5, 10, 20, 40]) {
        const options = { frame, fps, config };
        expect(spring(options)).toBeCloseTo(referenceSpring(options), 12);
      }
      expect(measureSpring({ fps, config })).toBe(referenceMeasureSpring({ fps, config }));
    }
  }
});

test("scoped spring matches Remotion at delayed forward and reverse boundaries", () => {
  for (const durationInFrames of [undefined, 20]) {
    for (const reverse of [false, true]) {
      for (const frame of [0, 3.5, 4, 4.5, 23.5, 24, 24.5, 27, 27.5]) {
        const options = { frame, fps: 30, delay: 4, durationInFrames, reverse,
          from: 9, to: 3, config: { damping: 40 } };
        expect(spring(options)).toBeCloseTo(referenceSpring(options), 12);
      }
    }
  }
});

test("scoped spring measures the last unsettled frame of typical oscillations", () => {
  for (const fps of [24, 30, 59, 60]) {
    for (const config of [{}, { damping: 5 }, { damping: 15 }, { overshootClamping: true }]) {
      for (const threshold of [0.001, 0.005, 0.02]) {
        expect(measureSpring({ fps, config, threshold })).toBe(referenceMeasureSpring({ fps, config, threshold }));
      }
    }
    for (const frame of [4, 5, 10, 23, 24, 25]) {
      const options = { frame, fps, delay: 4, durationInFrames: 20, from: 3, to: 9 };
      expect(spring(options)).toBeCloseTo(referenceSpring(options), 12);
    }
  }
});

test("scoped spring accounts for late oscillations that leave the rest threshold again", () => {
  const options = { fps: 120, config: { damping: 2 }, threshold: 0.02 };
  expect(referenceMeasureSpring(options)).toBe(428);
  expect(measureSpring(options)).toBe(461);
  expect(Math.abs(1 - spring({ ...options, frame: 460 }))).toBeGreaterThan(options.threshold);
});

test("scoped spring uses a bounded conservative rest estimate for very slow oscillations", () => {
  const config = { damping: 0.0002, stiffness: 0.000001 };
  const duration = measureSpring({ fps: 240, config });
  expect(duration).toBeGreaterThan(1_000_000);
  expect(Math.abs(1 - spring({ frame: duration, fps: 240, config }))).toBeLessThanOrEqual(0.005);
});

test("bounce and elastic easing match Remotion across segment boundaries", () => {
  for (const progress of [-0.25, 0, 0.2, 4 / 11, 6 / 11, 8 / 11, 10 / 11, 0.99, 1, 1.25]) {
    expect(Easing.bounce(progress)).toBeCloseTo(referenceEasing.bounce(progress), 12);
    expect(Easing.elastic()(progress)).toBeCloseTo(referenceEasing.elastic()(progress), 12);
    for (const bounciness of [0, 0.5, 2, 3]) {
      expect(Easing.elastic(bounciness)(progress)).toBeCloseTo(referenceEasing.elastic(bounciness)(progress), 12);
    }
  }
});

test("scoped circle and exponential curves preserve Remotion endpoints without changing native Easing", () => {
  for (const fraction of [-0.25, 0, 0.2, 1, 1.25]) {
    expect(remotionEasing.circle(fraction)).toBeCloseTo(referenceEasing.circle(fraction), 12);
    expect(remotionEasing.exp(fraction)).toBeCloseTo(referenceEasing.exp(fraction), 12);
  }
  expect(Easing.exp(0)).toBe(0);
  expect(Number.isNaN(Easing.circle(1.25))).toBe(true);
});

test("scoped cubic easing holds endpoint values without clipping interior overshoot", () => {
  const cases = [
    [remotionEasing.ease, referenceEasing.ease],
    [remotionEasing.bezier(0.25, 0.1, 0.25, 1), referenceEasing.bezier(0.25, 0.1, 0.25, 1)],
    [remotionEasing.bezier(0, -2, 1, 3), referenceEasing.bezier(0, -2, 1, 3)],
    [remotionEasing.bezier(0, 0, 1, 1), referenceEasing.bezier(0, 0, 1, 1)],
  ] as const;
  for (const [actual, reference] of cases) {
    for (const fraction of [-1, -0.25, 0, 0.1, 0.5, 0.9, 1, 1.25, 2]) {
      expect(actual(fraction)).toBeCloseTo(reference(fraction), 7);
    }
  }
  expect(Easing.ease(-0.25)).toBe(-0.25);
  expect(Easing.bezier(0.25, 0.1, 0.25, 1)(1.25)).toBe(1.25);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Bezier and ease hold a graphic before and after its keyframes in native export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-bezier-easing-"));
  try {
    const input = join(dir, "scene.jsx");
    const rawFrames = join(dir, "easing.rgba");
    await Bun.write(input, `
      import {AbsoluteFill, Composition, Easing, interpolate, registerRoot, useCurrentFrame} from "remotion";
      const custom = Easing.bezier(.25, .1, .25, 1);
      function Scene() {
        const frame = useCurrentFrame();
        const box = (easing, top) => <div style={{position:"absolute",left:Math.round(interpolate(frame,[1,3],[8,40],{easing})),top,width:3,height:4,background:"white"}} />;
        return <AbsoluteFill style={{background:"black"}}>{box(Easing.ease,2)}{box(custom,9)}</AbsoluteFill>;
      }
      registerRoot(() => <Composition id="EaseHold" component={Scene} fps={30} width={64} height={16} durationInFrames={5} />);
    `);
    const result = await render({input, remotionEntry: true, renderer: "cpu", out: join(dir, "easing.mp4"), rawFrames});
    expect(result).toMatchObject({backend: "cpu", frames: 5});
    const pixels = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
    for (const [y, easing] of [[3, referenceEasing.ease], [10, referenceEasing.bezier(.25, .1, .25, 1)]] as const) {
      for (let frame = 0; frame < 5; frame++) {
        const x = Math.round(referenceInterpolate(frame, [1, 3], [8, 40], {easing}));
        const row = pixels.subarray((frame * 16 + y) * 64 * 4, (frame * 16 + y + 1) * 64 * 4);
        const white = Array.from({length: 64}, (_, c) => c).filter(c => row[c * 4] === 255);
        expect(white).toEqual([x, x + 1, x + 2]);
      }
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 25_000);

test("scoped Easing.spring follows reference endpoints and continues only enabled tails", async () => {
  const config = { damping: 9, stiffness: 92, mass: 1, durationRestThreshold: 0.08 };
  for (const allowTail of [false, true]) {
    const options = { ...config, allowTail };
    const easing = remotionEasing.spring(options);
    const reference = referenceEasing.spring(options);
    const [input, output] = [[0, 20, 40], [10, 30, 36]] as const;
    expect(easing.remotionShouldExtendRight).toBe(allowTail);
    for (const fraction of [-0.05, 0, 0.3, 0.8, 1, 1.1, 1.5]) {
      expect(easing(fraction)).toBeCloseTo(reference(fraction), 9);
    }
    for (const extrapolateRight of ["clamp", "extend", "identity", "wrap"] as const) {
      for (const sample of [-3, 0, 9, 20, 21, 27, 40, 41, 48]) {
        expect(remotionInterpolate(sample, input, output, { easing: [easing, easing], extrapolateRight }))
          .toBeCloseTo(referenceInterpolate(sample, input, output, { easing: [reference, reference], extrapolateRight }), 9);
      }
    }
  }

  const dir = await mkdtemp(join(tmpdir(), "rendrix-spring-easing-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `import {Composition, registerRoot, Easing, interpolate, useCurrentFrame} from "remotion";
      const Scene = () => <span data-value={interpolate(useCurrentFrame(), [0,20,40], [10,30,36], {
        easing:[Easing.spring(${JSON.stringify({ ...config, allowTail: true })}), Easing.linear],
        extrapolateRight: "clamp"})}/>;
      registerRoot(() => <Composition id="SpringEasing" component={Scene} width={32} height={32} fps={30} durationInFrames={56}/>);`);
    await withRemotionRoot(entry, async root => {
      const scene = await selectRoot(root, "SpringEasing", {});
      for (const frame of [0, 9, 20, 21, 27, 44]) {
        const expected = referenceInterpolate(frame, [0, 20, 40], [10, 30, 36], {
          easing: [referenceEasing.spring({ ...config, allowTail: true }), referenceEasing.linear],
          extrapolateRight: "clamp",
        });
        const match = /data-value="([0-9e.+-]+)"/.exec(frameData(scene.component, scene.info, frame, scene.props).html);
        expect(Number(match?.[1])).toBeCloseTo(expected, 9);
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scoped interpolation applies custom easing at exact and clamped endpoints", () => {
  const easing = (t: number) => 0.25 + t * 0.5;
  const input = [0, 10, 20];
  const output = [10, 20, 40];
  for (const sample of [-2, 0, 5, 10, 20, 25]) {
    for (const mode of ["identity", "clamp", "extend"] as const) {
      const options = { easing, extrapolateLeft: mode, extrapolateRight: mode };
      expect(remotionInterpolate(sample, input, output, options)).toBeCloseTo(
        referenceInterpolate(sample, input, output, options), 10,
      );
    }
  }
  expect(remotionInterpolate(1, [0, 2], [7, 7], { easing: () => NaN })).toBe(7);
  expect(interpolate(0, input, output, { easing })).toBe(10);
  expect(interpolate(25, input, output, { easing })).toBe(40);
});

test("scoped interpolate posterizes before range selection and extrapolation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-posterize-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `import {Composition, registerRoot, interpolate} from "remotion";
      const Scene = ({sample, posterize, mode}) => <span data-value={interpolate(
        sample, [0, 5, 9], [10, 20, 50], {posterize, extrapolateLeft: mode, extrapolateRight: mode}
      )}/>;
      registerRoot(() => <Composition id="Posterize" component={Scene} width={32} height={32} fps={30} durationInFrames={1}/>);`);
    await withRemotionRoot(input, async root => {
      for (const posterize of [0.5, 2, 3]) {
        for (const mode of ["identity", "clamp", "extend"] as const) {
          for (const sample of [-3, 1.75, 5, 9, 13]) {
            const scene = await selectRoot(root, "Posterize", { sample, posterize, mode });
            const expected = referenceInterpolate(sample, [0, 5, 9], [10, 20, 50], {
              posterize, extrapolateLeft: mode, extrapolateRight: mode,
            });
            expect(frameData(scene.component, scene.info, 0, scene.props).html).toContain(`data-value="${expected}"`);
          }
        }
      }
      const invalid = await selectRoot(root, "Posterize", { sample: 1, posterize: 0 });
      expect(() => frameData(invalid.component, invalid.info, 0, invalid.props)).toThrow("posterize");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("caption adapters preserve SRT, VTT, whitespace, and forced page breaks", () => {
  const { captions } = parseSrt({ input: "1\n00:00:00,040 --> 00:00:00,300\nUsing\n" });
  expect(captions[0]).toEqual({ text: "Using", startMs: 40, endMs: 300, timestampMs: 170, confidence: 1 });
  expect(parseSrt({ input: serializeSrt({ lines: [captions] }) }).captions).toEqual(captions);
  expect(parseVtt({ input: "WEBVTT\n\n00:00.040 --> 00:00.300\nUsing" }).captions).toEqual(captions);
  const tokens = [captions[0],
    { ...captions[0], text: " native", startMs: 300, endMs: 600, pageBreakAfter: true },
    { ...captions[0], text: " video", startMs: 900, endMs: 1100 }];
  const { pages } = createTikTokStyleCaptions({ captions: tokens, combineTokensWithinMilliseconds: 1000 });
  expect(pages.map(({ text, startMs, durationMs }) => ({ text, startMs, durationMs }))).toEqual([
    { text: "Using native", startMs: 40, durationMs: 860 },
    { text: "video", startMs: 900, durationMs: 200 },
  ]);
  expect(pages[0].tokens[1]).toEqual({ text: " native", fromMs: 300, toMs: 600, pageBreakAfter: true });
});

test("scoped imports share timeline context and built-in captions/media adapters", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-scoped-imports-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `import {Composition, registerRoot, Series, Loop, interpolate, useCurrentFrame} from "remotion";
      import {Video, Audio} from "@remotion/media";
      import {parseSrt} from "@remotion/captions";
      const captions = parseSrt({input: "1\\n00:00:00,000 --> 00:00:01,000\\nFirst"});
      const Cue = ({text}) => <span data-extend={interpolate(-1,[0,1],[10,20])}>{text}:{useCurrentFrame()}</span>;
      const Scene = () => <Series>
        <Series.Sequence durationInFrames={3} layout="none"><Cue text={captions.captions[0].text}/></Series.Sequence>
        <Series.Sequence durationInFrames={4} offset={-1} layout="none">
          <Loop durationInFrames={2} times={2} layout="none"><Cue text="Loop"/></Loop>
          <Video muted src="clip.mp4" /><Audio src="clip.wav" />
        </Series.Sequence>
      </Series>;
      registerRoot(() => <Composition id="Timeline" component={Scene} width={64} height={48} fps={30} durationInFrames={6}/>);
    `);
    await withRemotionRoot(input, async root => {
      const scene = await selectRoot(root, "Timeline", undefined);
      const data = (frame: number) => frameData(scene.component, scene.info, frame, scene.props);
      expect(data(2).html).toContain('<span data-extend="0">First:2</span><span data-extend="0">Loop:0</span>');
      expect(data(4).html).toContain('<span data-extend="0">Loop:0</span>');
      expect(data(5).html).toContain('<span data-extend="0">Loop:1</span>');
      expect(data(2).html).toContain("rendrix-video:");
      expect(data(4).audio[0]).toMatchObject({ src: "clip.wav", frame: 2 });
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped TransitionSeries composes the native overlap pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-scoped-transitions-"));
  try {
    const input = join(dir, "entry.jsx");
    const rgba = join(dir, "render.rgba");
    await Bun.write(input, `import {AbsoluteFill, Composition, registerRoot} from "remotion";
      import {TransitionSeries, linearTiming} from "@remotion/transitions";
      import {fade} from "@remotion/transitions/fade";
      import {slide} from "@remotion/transitions/slide";
      import {wipe} from "@remotion/transitions/wipe";
      import {none} from "@remotion/transitions/none";
      import {iris} from "@remotion/transitions/iris";
      import {clockWipe} from "@remotion/transitions/clock-wipe";
      const dimensions = {width:32,height:32};
      const presentations = { iris: iris(dimensions), clock: clockWipe(dimensions), fade: fade(), slide: slide({direction:"from-left"}), wipe: wipe({direction:"from-left"}), none: none() };
      const Scene = ({effect}) => <TransitionSeries>
        <TransitionSeries.Sequence durationInFrames={4}><AbsoluteFill style={{background:"red"}}/></TransitionSeries.Sequence>
        <TransitionSeries.Transition timing={linearTiming({durationInFrames:2})} presentation={presentations[effect]}/>
        <TransitionSeries.Sequence durationInFrames={4}><AbsoluteFill style={{background:"blue"}}/></TransitionSeries.Sequence>
      </TransitionSeries>;
      registerRoot(() => <Composition id="Transition" component={Scene} defaultProps={{effect:"fade"}} width={32} height={32} fps={30} durationInFrames={6}/>);
    `);
    for (const effect of ["fade", "slide", "wipe", "none", "iris", "clock"]) {
      await render({ input, out: join(dir, "video.mp4"), rawFrames: rgba, remotionEntry: true,
        renderer: "cpu", inputProps: { effect } });
      const data = new Uint8Array(await Bun.file(rgba).arrayBuffer());
      const rgb = (frame: number, x = 8, y = 16) => {
        const offset = (frame * 32 * 32 + y * 32 + x) * 4;
        return [...data.slice(offset, offset + 3)];
      };
      expect(rgb(2)).toEqual(effect === "none" ? [0,0,255] : [255,0,0]);
      if (effect === "fade") {
        expect(rgb(3)[0]).toBeGreaterThan(100);
        expect(rgb(3)[2]).toBeGreaterThan(100);
      } else if (effect === "iris") {
        expect(rgb(3, 16)).toEqual([0,0,255]);
        expect(rgb(3, 2, 2)).toEqual([255,0,0]);
        expect(rgb(3, 29, 29)).toEqual([255,0,0]);
      } else if (effect === "clock") {
        expect(rgb(3, 8, 8)).toEqual([255,0,0]);
        expect(rgb(3, 24, 8)).toEqual([0,0,255]);
        expect(rgb(3, 24, 24)).toEqual([0,0,255]);
      } else {
        expect(rgb(3)).toEqual([0,0,255]);
        expect(rgb(3, 24)).toEqual(effect === "none" ? [0,0,255] : [255,0,0]);
      }
      expect(rgb(4)).toEqual([0,0,255]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test("scoped transition imports explain unsupported presentations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-unsupported-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, 'import "@remotion/transitions/flip";');
    await expect(withRemotionRoot(input, async () => {})).rejects.toThrow(
      "Unsupported in Rendrix Remotion entry mode: @remotion/transitions/flip",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped CSS imports and SVG assets render native pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-scoped-styles-"));
  try {
    const input = join(dir, "entry.jsx");
    const rgba = join(dir, "render.rgba");
    await Bun.write(join(dir, "nested.css"), ":where(::before, ::after){box-sizing:border-box} .bg-local{background-color:#ff0000}");
    await Bun.write(join(dir, "entry.css"), '@import "./nested.css"; .block{position:absolute;left:0;top:0;width:16px;height:32px}');
    await Bun.write(join(dir, "asset.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="32"><rect width="16" height="32" fill="#0000ff"/></svg>');
    await Bun.write(input, `import {Composition, Img, registerRoot} from "remotion";
      import "./entry.css";
      import mark from "./asset.svg";
      const Scene = () => <><div className="block bg-local"/><Img src={mark}
        style={{position:"absolute",left:16,top:0,width:16,height:32}} /></>;
      registerRoot(() => <Composition id="Styles" component={Scene} width={32} height={32} fps={30} durationInFrames={1}/>);
    `);
    await render({ input, out: join(dir, "video.mp4"), rawFrames: rgba, remotionEntry: true, renderer: "cpu" });
    const data = new Uint8Array(await Bun.file(rgba).arrayBuffer());
    const rgb = (x: number) => [...data.slice((16 * 32 + x) * 4, (16 * 32 + x) * 4 + 3)];
    expect(rgb(8)).toEqual([255,0,0]);
    expect(rgb(24)).toEqual([0,0,255]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test("scoped remote media references resolve only through an explicit local manifest", async () => {
  const previous = process.env.RENDRIX_ASSET_MAP;
  const dir = await mkdtemp(join(tmpdir(), "rendrix-local-map-"));
  try {
    const entry = join(dir, "entry.jsx");
    const manifest = join(dir, "assets.json");
    const remote = "https://example.invalid/render-assets/voice.wav?version=2";
    await Bun.write(join(dir, "voice.wav"), "");
    await Bun.write(manifest, JSON.stringify({ [remote]: "./voice.wav" }));
    await Bun.write(entry, `import {Composition, registerRoot} from "remotion";
      import {Audio} from "@remotion/media";
      registerRoot(() => <Composition id="Mapped" component={() => <Audio src={${JSON.stringify(remote)}}/>}
        width={32} height={32} fps={30} durationInFrames={1}/>);
    `);
    const asset = () => withRemotionRoot(entry, async root => {
      const scene = await selectRoot(root, "Mapped", undefined);
      return frameData(scene.component, scene.info, 0, scene.props).audio[0].src;
    });
    process.env.RENDRIX_ASSET_MAP = manifest;
    expect(await asset()).toMatch(/^file:.*voice\.wav$/);
    delete process.env.RENDRIX_ASSET_MAP;
    await expect(asset()).rejects.toThrow("requires a local mapping");
  } finally {
    if (previous === undefined) delete process.env.RENDRIX_ASSET_MAP;
    else process.env.RENDRIX_ASSET_MAP = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("unsupported browser canvas fails native still rendering and preserves output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-browser-only-"));
  try {
    const input = join(dir, "entry.jsx");
    const out = join(dir, "still.png");
    await Bun.write(input, `import {Composition, registerRoot} from "remotion";
      registerRoot(() => <Composition id="Canvas" component={() => <canvas/>} width={32} height={32} fps={30} durationInFrames={1}/>);
    `);
    await Bun.write(out, "previous");
    await expect(renderStill({ input, out, frame: 0, remotionEntry: true, renderer: "cpu" })).rejects.toThrow();
    expect(await Bun.file(out).text()).toBe("previous");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("TransitionSeries overlay spans the cut without moving either sequence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-overlay-"));
  try {
    const input = join(dir, "entry.jsx");
    const rgba = join(dir, "render.rgba");
    await Bun.write(input, `import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      import {TransitionSeries} from "@remotion/transitions";
      const Overlay = () => <div style={{position:"absolute",width:16,height:32,background:useCurrentFrame()===0?"lime":"yellow"}}/>;
      const Scene = ({offset}) => <TransitionSeries>
        <TransitionSeries.Sequence durationInFrames={3}><AbsoluteFill style={{background:"red"}}/></TransitionSeries.Sequence>
        <TransitionSeries.Overlay durationInFrames={2} offset={offset}><Overlay/></TransitionSeries.Overlay>
        <TransitionSeries.Sequence durationInFrames={3}><AbsoluteFill style={{background:"blue"}}/></TransitionSeries.Sequence>
      </TransitionSeries>;
      registerRoot(() => <Composition id="Overlay" component={Scene} defaultProps={{offset:0}} width={32} height={32} fps={30} durationInFrames={6}/>);
    `);
    const out = join(dir, "video.mp4");
    const options = { input, out, rawFrames: rgba, remotionEntry: true, renderer: "cpu" as const };
    for (const offset of [0, 1]) {
      const result = await render({ ...options, inputProps: { offset } });
      expect(result.frames).toBe(6);
      const data = new Uint8Array(await Bun.file(rgba).arrayBuffer());
      const rgb = (frame: number, x: number) => {
        const i = (frame * 32 * 32 + 16 * 32 + x) * 4;
        return [...data.slice(i, i + 3)];
      };
      for (const frame of [0, 1, 2, 3, 4, 5]) {
        const underlying = frame < 3 ? [255,0,0] : [0,0,255];
        expect(rgb(frame, 24)).toEqual(underlying);
        expect(rgb(frame, 8)).toEqual(frame === 2 + offset ? [0,255,0] : frame === 3 + offset ? [255,255,0] : underlying);
      }
    }
    const previous = await Bun.file(out).arrayBuffer();
    await expect(render({ ...options, inputProps: { offset: -4 } })).rejects.toThrow("starts before");
    expect(await Bun.file(out).arrayBuffer()).toEqual(previous);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("TransitionSeries supports bookend transitions without shortening its sole scene", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-bookends-"));
  try {
    const input = join(dir, "entry.jsx"), rawFrames = join(dir, "frames.rgba");
    await Bun.write(input, `import {AbsoluteFill, Composition, registerRoot} from "remotion";
      import {TransitionSeries, linearTiming, fade} from "@remotion/transitions";
      const timing = linearTiming({durationInFrames:2});
      const scene = ({from, limit}) => <TransitionSeries from={from} durationInFrames={limit}>
        <TransitionSeries.Transition timing={timing} presentation={fade()}/>
        <TransitionSeries.Sequence durationInFrames={5}><AbsoluteFill style={{background:"red"}}/></TransitionSeries.Sequence>
        <TransitionSeries.Transition timing={timing} presentation={fade({shouldFadeOutExitingScene:true})}/>
      </TransitionSeries>;
      registerRoot(() => <Composition id="Bookend" component={scene} defaultProps={{from:0}} width={16} height={16} fps={30} durationInFrames={6}/>);
    `);
    const options = { input, rawFrames, out: join(dir, "video.mp4"), renderer: "cpu" as const, remotionEntry: true };
    const result = await render(options);
    expect(result.frames).toBe(6);
    let pixels = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
    const rgb = (frame: number) => [...pixels.slice(frame * 16 * 16 * 4, frame * 16 * 16 * 4 + 3)];
    expect(rgb(0)).toEqual([255,255,255]);
    expect(rgb(2)).toEqual([255,0,0]);
    expect(rgb(4)[1]).toBeGreaterThan(100);
    expect(rgb(5)).toEqual([255,255,255]);
    await render({ ...options, inputProps: { from: 1, limit: 4 } });
    pixels = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
    expect(rgb(1)).toEqual([255,255,255]);
    expect(rgb(3)).toEqual([255,0,0]);
    expect(rgb(5)).toEqual([255,255,255]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("Tailwind v4 compiles through Bun and produces native pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-tailwind-native-"));
  const previous = process.env.RENDRIX_TAILWIND;
  try {
    const input = new URL("./fixtures/tailwind-scope/entry.jsx", import.meta.url).href;
    const rawFrames = join(dir, "frames.rgba");
    process.env.RENDRIX_TAILWIND = "1";
    await render({ input, out: join(dir, "video.mp4"), rawFrames, remotionEntry: true, renderer: "cpu" });
    const pixels = new Uint8Array(await Bun.file(rawFrames).arrayBuffer());
    const center = (16 * 32 + 16) * 4;
    expect([...pixels.subarray(center, center + 4)]).toEqual([255, 0, 0, 255]);
  } finally {
    if (previous === undefined) delete process.env.RENDRIX_TAILWIND;
    else process.env.RENDRIX_TAILWIND = previous;
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("numeric wrap and segment easing agree with pinned Remotion before and after the range", () => {
  const input = [2, 5, 12], output = [1, 21, 5];
  const easing = [(x: number) => x * x, (x: number) => Math.sqrt(x)];
  for (const left of ["wrap", "identity", "clamp"] as const) {
    for (const right of ["wrap", "extend", "clamp"] as const) {
      for (const posterize of [undefined, 0.5, 2]) {
        for (const frame of [-73.25, -8, -1, 1, 2, 3.5, 5, 8.25, 12, 12.5, 15, 22, 105]) {
          const options = {easing, posterize, extrapolateLeft: left, extrapolateRight: right};
          expect(remotionInterpolate(frame, input, output, options)).toBeCloseTo(
            referenceInterpolate(frame, input, output, options), 12,
          );
        }
      }
    }
  }
  expect(interpolate(35, [0, 10, 30], [0, 100, 200], {extrapolate:"wrap"})).toBe(50);
  expect(remotionInterpolate(40, [4], [7], {extrapolateRight:"wrap"})).toBe(7);
  expect(() => remotionInterpolate(3, input, output, {easing: [easing[0]]})).toThrow("one easing function per segment");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped numeric wrap moves native pixels through a second cycle", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wrap-"));
  try {
    const output = join(dir, "loop.png");
    const input = "tests/fixtures/remotion-scope/wrapped.jsx";
    const res = await renderStill({input, out: output, composition: "Wrapped", remotionEntry:true, renderer:"cpu", frame:15});
    expect(res.frame).toBe(15);
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", output,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    const pixel = (x: number, y: number) => Array.from(decoded.stdout.slice((y * 40 + x) * 3, (y * 40 + x) * 3 + 3));
    expect(pixel(17, 4)).toEqual([255, 0, 0]);
    expect(pixel(17, 12)).toEqual([0, 0, 255]);
    expect(pixel(4, 4)).toEqual([255, 255, 255]);
    expect(pixel(24, 4)).toEqual([255, 255, 255]);
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
});

test("scoped signed-area scale matches pinned Remotion across signs, easing and extrapolation", () => {
  for (const stops of [[0, 1, 4], [-3, -1, 2], [1, -2, -2]]) {
    for (const mode of ["clamp", "extend", "wrap", "identity"] as const) {
      for (const posterize of [undefined, 0.5]) {
        for (const frame of [-11.75, -1, 0, 0.25, 2, 2.75, 6, 6.25, 20.5]) {
          const options = {
            output: "perceptual-scale" as const,
            extrapolateLeft: mode, extrapolateRight: mode, posterize,
            easing: [(x: number) => x * x, (x: number) => 1 - (1 - x) ** 3],
          };
          expect(remotionInterpolate(frame, [0, 2, 6], stops, options)).toBeCloseTo(
            referenceInterpolate(frame, [0, 2, 6], stops, options), 12,
          );
        }
      }
    }
  }
  expect(remotionInterpolate(1, [0, 2], [0, 1], {output:"linear"})).toBe(0.5);
  expect(remotionInterpolate(1, [0, 2], [-1, 1], {output:"perceptual-scale"})).toBe(0);
  expect(remotionInterpolate(40, [4], [-3], {output:"perceptual-scale"})).toBe(-3);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native JSX scales visible area instead of side length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-scale-"));
  try {
    const output = join(dir, "scaled.png");
    await renderStill({
      input:"tests/fixtures/remotion-scope/perceptual-scale.jsx", out:output,
      composition:"PerceptualScale", remotionEntry:true, renderer:"cpu", frame:16,
    });
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", output,
      "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    let red = 0;
    for (let i = 0; i < decoded.stdout.length; i += 3) {
      if (decoded.stdout[i] === 255 && decoded.stdout[i + 1] === 0 && decoded.stdout[i + 2] === 0) red++;
    }
    expect(red).toBe(64); // At 25% of the animation: 8×8 px, not the linear 4×4.
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
});

test("scoped spring rest measurements remain isolated by FPS, solver values and threshold", () => {
  const config = { damping: 35, stiffness: 100, mass: 1 };
  const expected = () => referenceMeasureSpring({ fps: 30, config, threshold: 0.005 });
  const initial = measureSpring({ fps: 30, config });
  expect(initial).toBe(expected());
  config.stiffness = 144;
  config.mass = 2;
  expect(measureSpring({ fps: 30, config })).toBe(expected());
  expect(measureSpring({ fps: 30, config })).not.toBe(initial);
  for (const fps of [30, 59]) {
    for (const threshold of [0.003, 0.02]) {
      const result = referenceMeasureSpring({ fps, config, threshold });
      expect(measureSpring({ fps, config: { ...config }, threshold })).toBe(result);
      expect(measureSpring({ fps, config: { ...config }, threshold })).toBe(result);
    }
  }
  // Churn more than one cache's worth of valid inputs and revisit the older values.
  for (let i = 0; i < 200; i++) measureSpring({ fps: 30, config: { damping: 30 + i / 100, stiffness: 64 + i } });
  expect(measureSpring({ fps: 30, config })).toBe(expected());
  expect(() => measureSpring({ fps: 30, config, threshold: 0 })).toThrow();
});

test("opt-in caption silence breaks work without spaces and leave an empty gap", () => {
  const captions = [
    {text:"幕末",startMs:0,endMs:200},
    {text:"外交",startMs:200,endMs:410},
    {text:"開港",startMs:910,endMs:1080},
    {text:"へ",startMs:1080,endMs:1200},
    {text:" 次",startMs:1700,endMs:1880},
  ].map(c => ({...c, timestampMs:null, confidence:null}));
  const base = {captions, combineTokensWithinMilliseconds:2000};
  expect(createTikTokStyleCaptions(base).pages.map(x => x.text)).toEqual(["幕末外交開港へ 次"]);
  expect(createTikTokStyleCaptions({...base, breakOnSilenceAfterMilliseconds:500}).pages.map(
    ({text, startMs, durationMs}) => [text,startMs,durationMs],
  )).toEqual([["幕末外交",0,410],["開港へ",910,290],["次",1700,180]]);
  expect(createTikTokStyleCaptions({...base, breakOnSilenceAfterMilliseconds:501}).pages).toHaveLength(1);
});

test("the furthest end of overlapping caption tokens controls the silence threshold", () => {
  const captions = [
    {text:"long",startMs:0,endMs:900},
    {text:" overlap",startMs:50,endMs:100},
    {text:" continuation",startMs:510,endMs:550},
    {text:" pause",startMs:1300,endMs:1360},
  ].map(c => ({...c, timestampMs:null, confidence:null}));
  const opts = {captions, combineTokensWithinMilliseconds:2000, breakOnSilenceAfterMilliseconds:400};
  expect(createTikTokStyleCaptions(opts).pages.map(({text,startMs,durationMs})=>[text,startMs,durationMs])).toEqual([
    ["long overlap continuation",0,900],["pause",1300,60],
  ]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Japanese caption pages disappear during a real pause in CPU export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-caption-gap-"));
  try {
    const input = join(dir, "entry.jsx"), out = join(dir, "out.mp4"), raw = join(dir, "frame.rgba");
    await Bun.write(input, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      import {createTikTokStyleCaptions, parseSrt} from "@remotion/captions";
      const {captions} = parseSrt({input:"1\\n00:00:00,000 --> 00:00:00,200\\n幕末\\n\\n2\\n00:00:00,200 --> 00:00:00,400\\n外交\\n\\n3\\n00:00:00,900 --> 00:00:01,100\\n開港\\n"});
      const {pages} = createTikTokStyleCaptions({captions,combineTokensWithinMilliseconds:2000,breakOnSilenceAfterMilliseconds:500});
      function Scene() {
        const now = useCurrentFrame() * 100;
        const page = pages.find(p => p.startMs <= now && now < p.startMs + p.durationMs);
        const color = page?.text === "幕末外交" ? "red" : page?.text === "開港" ? "blue" : page ? "lime" : "black";
        return <AbsoluteFill style={{backgroundColor:color}}>{page?.text}</AbsoluteFill>;
      }
      registerRoot(() => <Composition id="JapanesePauses" component={Scene} width={64} height={32} fps={10} durationInFrames={12}/>);
    `);
    await render({ input, out, rawFrames: raw, renderer: "cpu", remotionEntry: true });
    const bytes = new Uint8Array(await Bun.file(raw).arrayBuffer());
    const pixel = (frame: number) => [...bytes.subarray((frame * 64 * 32 + 1000) * 4, (frame * 64 * 32 + 1000) * 4 + 3)];
    expect(bytes.length).toBe(64 * 32 * 4 * 12);
    for (const frame of [0,3]) expect(pixel(frame)).toEqual([255,0,0]);
    for (const frame of [4,8,11]) expect(pixel(frame)).toEqual([0,0,0]);
    for (const frame of [9,10]) expect(pixel(frame)).toEqual([0,0,255]);
  } finally { await rm(dir, {recursive:true,force:true}); }
}, 20_000);
