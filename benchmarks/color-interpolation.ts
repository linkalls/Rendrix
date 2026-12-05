import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {interpolateColors as after} from "../packages/rendrix/src/interpolation";
import {interpolateColors as reference} from "remotion";
const input = [0, 30, 60, 90];
const fixed = ["rebeccapurple", "#1234", "hsl(60,100%,50%)", "#eeeeffaa"];
const churn = Array.from({length: 100000}, (_, i) => Array.from({length: 4}, (_, j) =>
  "#" + (i * 4 + j).toString(16).padStart(6, "0")));
const baselineFile = process.argv[2];
if (!baselineFile) throw Error("Usage: bun benchmarks/color-interpolation.ts path/to/baseline-interpolation.ts");
const {interpolateColors: before} = await import(pathToFileURL(resolve(baselineFile)).href) as
  {interpolateColors: typeof after};
const implementations = [before, after, reference];
console.log("Median ms / 100,000 calls: baseline, current, Remotion 4.0.547");
for (const [name, palette] of [["fixed", (i: number) => fixed], ["churn", (i: number) => churn[i]!]] as const) {
  const durations = implementations.map(() => [] as number[]);
  const checks = [];
  for (let run = -2; run < 7; run++) {
    for (let j = 0; j < implementations.length; j++) {
      const index = (j + run + 3) % implementations.length;
      const fn = implementations[index]!;
      let sum = 0;
      const start = performance.now();
      for (let i = 0; i < 100000; i++) {
        const s = fn(i % 91, input, palette(i));
        sum = (Math.imul(sum, 31) + s.length + s.charCodeAt(5)) | 0;
      }
      const elapsed = performance.now() - start;
      if (run >= 0) durations[index]!.push(elapsed);
      checks.push(sum);
    }
  }
  if (new Set(checks).size !== 1) throw Error("checksum mismatch");
  console.log(name, durations.map(values => values.toSorted((a,b)=>a-b)[3]!.toFixed(2)));
}
