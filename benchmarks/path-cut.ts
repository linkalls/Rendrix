// Hot-path geometry and serialization, not rasterization or encoding.
import { cutPath as native } from "../packages/rendrix/src/remotion-paths";
import { cutPath as reference } from "@remotion/paths";
const samples = [
  "M10 12 H70 V40 H15 Z M28 73 H113",
  "M0 0 C10 20 30 -10 50 20 S60 30 70 25 Q78 31 85 20 T93 18",
  "M0 0 A40 50 10 1 0 46 36",
];
const batches = { native: [] as number[], reference: [] as number[] };
const calls = 10_000;
function measure(cut: typeof native) {
  let bytes = 0;
  const start = performance.now();
  for (let i = 0; i < calls; i++) bytes += cut(samples[i % samples.length]!, 1 + (i * 31 % 97)).length;
  if (bytes < calls) throw new Error("Missing cut path output");
  return performance.now() - start;
}
for (let i = -3; i < 9; i++) {
  for (const name of i % 2 ? ["reference", "native"] as const : ["native", "reference"] as const) {
    const elapsed = measure(name === "native" ? native : reference);
    if (i >= 0) batches[name].push(elapsed);
  }
}
const median = (values: number[]) => values.toSorted((a, b) => a - b)[4]!;
console.log(JSON.stringify({ calls, units: "milliseconds", batches,
  native: median(batches.native), reference: median(batches.reference),
  pairedSpeedup: median(batches.native.map((time, i) => batches.reference[i]! / time)),
}, null, 2));
