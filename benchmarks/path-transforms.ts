// Geometry and serialization only. No renderer, browser or movie encoding.
import * as rendrix from "../packages/rendrix/src/remotion-paths";
import * as remotion from "@remotion/paths";

const paths = [
  "m15 25h25v15h-10l-15 12z m8 5 10 0 0 7z",
  "M15 38C15 18 45 18 45 38S75 56 75 38Q75 25 90 25T109 45L103 57Z",
  "M10 20L34 16 42 48 10 37Z M45 25h28v12h-28z",
  "M35 20a18 24 33 1 1 10 12",
];
const iterations = 5_000;
const implementations = { rendrix, remotion };
type Implementation = keyof typeof implementations;

function time(key: Implementation) {
  const lib = implementations[key];
  const start = performance.now();
  let chars = 0;
  for (let i = 0; i < iterations; i++) {
    const path = paths[i % paths.length]!;
    const x = i / iterations;
    const y = 1 - x;
    chars += lib.translatePath(path, x, y).length;
    chars += lib.centerPath(path, { x, y }).length;
    chars += lib.resetPath(path).length;
    chars += lib.scalePath(path, .5 + x, 1 + y).length;
  }
  if (!chars) throw new Error("Benchmark produced no paths");
  return performance.now() - start;
}

const times: Record<Implementation, number[]> = { rendrix: [], remotion: [] };
for (let i = 0; i < 3; i++) {
  time("rendrix");
  time("remotion");
}
for (let i = 0; i < 9; i++) {
  const order: Implementation[] = i % 2 === 0 ? ["rendrix", "remotion"] : ["remotion", "rendrix"];
  for (const key of order) times[key].push(time(key));
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
console.log(JSON.stringify({
  callsPerTrial: 4 * iterations,
  timesMs: times,
  medianMs: { rendrix: median(times.rendrix), remotion: median(times.remotion) },
}, null, 2));
