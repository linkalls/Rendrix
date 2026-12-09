// Warm, fixed contours and changing progress. Measures only path strings, not video.
// Pass --keyframes for a three-shape sequence with mixed line/curve commands.
import { interpolatePath as rendrix, interpolatePaths as rendrixKeyframes } from "../packages/rendrix/src/remotion-paths";
import { interpolatePath as remotion, interpolatePaths as remotionKeyframes } from "@remotion/paths";

import { times as keyframeTimes, shapes, keyframeOptions } from "../tests/fixtures/remotion-scope/path-keyframes-data";

const pairs = [
  ["m18 25 h80 v80 h-80 z m22 22 h35 v36 h-35 z", "M28 14 L117 34 101 107 13 92 Z M46 37 L83 46 79 81 37 73 Z"],
  ["M128 32 Q139 2 158 27 T200 20 C218 14 235 24 244 49", "m130 40 q16 29 31 5 t41 6 c15 10 28 -10 43 -15"],
  ["M126 96 C139 37 154 127 170 102 S207 47 231 107 Z", "M126 70 C142 43 155 72 175 108 S213 84 234 70 Z"],
] as const;
const keyframes = process.argv.includes("--keyframes");
const methods = { rendrix, remotion };
const keyframeMethods = { rendrix: rendrixKeyframes, remotion: remotionKeyframes };
const callsPerTrial = 20_000;
const times = { rendrix: [] as number[], remotion: [] as number[] };

function run(name: keyof typeof methods) {
  const interpolate = methods[name];
  const animate = keyframeMethods[name];
  const start = performance.now();
  let bytes = 0;
  for (let i = 0; i < callsPerTrial; i++) {
    if (keyframes) {
      bytes += animate((i * 31 % 3401) / 100 - 4, keyframeTimes, shapes, keyframeOptions).length;
    } else {
      const [from, to] = pairs[i % pairs.length]!;
      bytes += interpolate(((i * 31) % 999 + 1) / 1000, from, to).length;
    }
  }
  if (bytes < callsPerTrial) throw new Error("Benchmark did not produce SVG paths");
  return performance.now() - start;
}

for (let i = 0; i < 3; i++) {
  run("rendrix");
  run("remotion");
}
for (let i = 0; i < 9; i++) {
  const order = (i % 2 ? ["remotion", "rendrix"] : ["rendrix", "remotion"]) as (keyof typeof methods)[];
  for (const name of order) times[name].push(run(name));
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
console.log(JSON.stringify({ mode: keyframes ? "keyframes" : "two-path", callsPerTrial, timesMs: times,
  medianMs: { rendrix: median(times.rendrix), remotion: median(times.remotion) } }, null, 2));
