import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {interpolate as reference} from "remotion";
import {frameData, useCurrentFrame} from "../packages/rendrix/src/index";
import {remotionInterpolate as current} from "../packages/rendrix/src/interpolation";

const baselineFile = process.argv[2];
if (!baselineFile) throw Error("Usage: bun benchmarks/numeric-interpolation.tsx path/to/baseline-interpolation.ts");
const {remotionInterpolate: baseline} = await import(pathToFileURL(resolve(baselineFile)).href) as
  {remotionInterpolate: typeof current};
const implementations = [baseline, current, reference] as const;
const points = [0, 12, 30, 50], stops = [-0.25, 1.75, 0.25, 5];
const quadratic = (t: number) => t * t;
const singleCurve = {easing: quadratic, extrapolateLeft: "clamp", extrapolateRight: "clamp"} as const;
const explicit = {easing: [quadratic, quadratic, quadratic],
  extrapolateLeft: "clamp", extrapolateRight: "clamp"} as const;

function measure<T>(label: string, cases: readonly (() => T)[]) {
  const elapsed = cases.map(() => [] as number[]);
  let expected: T | undefined;
  for (let run = 0; run < 12; run++) {
    for (let shift = 0; shift < cases.length; shift++) {
      const i = (run + shift) % cases.length;
      const start = performance.now();
      const result = cases[i]!();
      const millis = performance.now() - start;
      if (run === 0 && shift === 0) expected = result;
      else if (result !== expected) throw Error(label + ": mismatched outputs");
      if (run >= 3) elapsed[i]!.push(millis);
    }
  }
  return {test: label, median_ms: elapsed.map(values => Number(values.toSorted((a,b) => a-b)[4]!.toFixed(3))),
    trials_ms: elapsed.map(values => values.map(value => Number(value.toFixed(3))))};
}

const results = ([["default: 300000 evaluations", undefined],
  ["single explicit easing: 300000 evaluations", singleCurve],
  ["per-segment easing: 300000 evaluations", explicit]] as const).map(([label, options]) =>
  measure(label, implementations.map(fn => () => {
    let sum = 0;
    for (let i = 0; i < 300_000; i++) sum += fn(i % 70 - 10, points, stops, options);
    return sum;
  })));

const bars = Array.from({length: 240}, (_, index) => ({key: index, phase: index % 50}));
const config = {width: 1280, height: 720, fps: 30, durationInFrames: 150};
for (const [label, options] of [["default", undefined], ["per-segment easing", explicit]] as const) {
  const frames = implementations.map(fn => {
    function MovingBars() {
      const frame = useCurrentFrame();
      return <div>{bars.map(({key, phase}) => {
        const value = fn((frame + phase) % 70 - 10, points, stops, options);
        return <span key={key} style={{height: 20 + value * 12}} />;
      })}</div>;
    }
    return (frame: number) => frameData(MovingBars, config, frame).html;
  });
  // Compare actual HTML, not just lengths; keep the verification outside timings.
  for (let frame = 0; frame < config.durationInFrames; frame++) {
    const rendered = frames.map(compose => compose(frame));
    if (new Set(rendered).size !== 1) throw Error(label + ": mismatched HTML at frame " + frame);
  }
  results.push(measure("HTML: 150 frames × 240 bars / " + label, frames.map(compose => () => {
    let length = 0;
    for (let frame = 0; frame < config.durationInFrames; frame++) length += compose(frame).length;
    return length;
  })));
}
console.log(JSON.stringify({bun: Bun.version, columns: ["baseline", "current", "Remotion 4.0.547"],
  html_frames_verified_per_case: config.durationInFrames, warmup_rounds: 3, timed_rounds: 9, results}, null, 2));
