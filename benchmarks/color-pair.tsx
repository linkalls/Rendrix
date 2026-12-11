import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {interpolateColors as reference} from "remotion";
import {frameData, useCurrentFrame} from "../packages/rendrix/src/index";
import {interpolateColors as current} from "../packages/rendrix/src/interpolation";

const baselineFile = process.argv[2];
if (!baselineFile) throw Error("Usage: bun benchmarks/color-pair.tsx BASELINE_INTERPOLATION_SOURCE");
const {interpolateColors: baseline} = await import(pathToFileURL(resolve(baselineFile)).href) as
  {interpolateColors: typeof current};
const algorithms = [baseline, current, reference] as const;
const trials = 9, warmup = 3, calls = 200_000;
const fromTo = [-4, 120], multiClock = [-4, 15, 40, 120];
const palette = ["rebeccapurple", "#1234"];
const multicolor = ["rebeccapurple", "#1234", "#00ff77", "#eeeeffaa"];
const generated = Array.from({length: calls}, (_, i) => [
  "#" + (i * 2).toString(16).padStart(6, "0"),
  "#" + (i * 2 + 1).toString(16).padStart(6, "0"),
]);
function measure(test: string, functions: readonly (() => number)[], compareReference = true) {
  const expected: Array<number | undefined> = [];
  const times = functions.map(() => [] as number[]);
  for (let run = 0; run < warmup + trials; run++) {
    for (let shift = 0; shift < functions.length; shift++) {
      const i = (run + shift) % functions.length;
      const started = performance.now();
      const result = functions[i]!();
      const elapsed = performance.now() - started;
      expected[i] ??= result;
      if (expected[i] !== result) throw Error(test + ": nondeterministic output checksum");
      if (run >= warmup) times[i]!.push(elapsed);
    }
  }
  if (expected[0] !== expected[1] || (compareReference && expected[0] !== expected[2]))
    throw Error(test + ": output checksum mismatch");
  return {test, median_ms: times.map(values => Number(values.toSorted((a, b) => a - b)[4]!.toFixed(3))),
    trials_ms: times.map(values => values.map(value => Number(value.toFixed(3))))};
}
const cases = [
  {test: "two stops / fixed", clock: fromTo, color: () => palette},
  {test: "two stops / unique", clock: fromTo, color: (i: number) => generated[i]!},
  {test: "four stops / fixed", clock: multiClock, color: () => multicolor, control: true},
];
let referenceFourStopRoundingDifferences = 0;
const results = cases.map(({test, clock, color, control}) => {
  for (let i = 0; i < (control ? 150 : 500); i++) {
    const [oldValue, newValue, refValue] = algorithms.map(fn => fn(i % 150 - 10, clock, color(i)));
    if (oldValue !== newValue) throw Error(test + ": regression at " + i);
    if (oldValue !== refValue) {
      if (!control) throw Error(test + ": reference mismatch at " + i);
      // The baseline's rounding at a half-thousandth of alpha is already
      // different in this workload. Compare times and keep the discrepancy visible.
      referenceFourStopRoundingDifferences++;
    }
  }
  return measure(test, algorithms.map(fn => () => {
    let sum = 0;
    for (let i = 0; i < calls; i++) {
      const s = fn(i % 150 - 10, clock, color(i));
      sum = (Math.imul(sum, 31) + s.length + s.charCodeAt(5) + s.charCodeAt(s.length - 3)) | 0;
    }
    return sum;
  }), !control);
});
const config = {width: 1280, height: 720, fps: 30, durationInFrames: 150};
const nodes = Array.from({length: 240}, (_, i) => i);
const renders = algorithms.map(fn => {
  function Grid() {
    const frame = useCurrentFrame();
    return <div>{nodes.map(node =>
      <span key={node} style={{backgroundColor: fn((frame + node) % 150 - 10, fromTo, palette)}} />)}</div>;
  }
  return (frame: number) => frameData(Grid, config, frame).html;
});
for (let frame = 0; frame < config.durationInFrames; frame++) {
  if (new Set(renders.map(render => render(frame))).size !== 1)
    throw Error("Rendered JSX differs at frame " + frame);
}
results.push(measure("React HTML / 150 frames × 240 nodes", renders.map(render => () => {
  let sum = 0;
  for (let frame = 0; frame < config.durationInFrames; frame++) sum += render(frame).length;
  return sum;
})));
console.log(JSON.stringify({bun: Bun.version, columns: ["baseline", "current", "Remotion 4.0.547"],
  warmup, trials, calls_per_micro_trial: calls, html_frames_verified: config.durationInFrames,
  reference_rounding_differences_four_stop_control: referenceFourStopRoundingDifferences, results}, null, 2));
