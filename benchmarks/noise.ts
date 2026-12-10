import { cpus } from "node:os";
import * as rendrix from "../packages/rendrix/src/remotion-noise";
import * as remotion from "@remotion/noise";

const projects = { Rendrix: rendrix, "Remotion 4.0.547": remotion };
const order = Object.keys(projects) as (keyof typeof projects)[];
for (const count of [4, 32]) {
  // Rotating more than the cache capacity rebuilds the tables on each call.
  const calls = count === 4 ? 150_000 : 6_000;
  const points = Array.from({ length: calls / 3 }, (_, i) => [
    i / 120, Math.sin(i / 900), Math.cos(i / 300), (i % 132) / 85,
  ] as const);
  const seeds = Array.from({ length: count }, (_, i) => `particle-${i}`);
  function run(which: keyof typeof projects) {
    const { noise2D, noise3D, noise4D } = projects[which];
    const started = performance.now();
    let checksum = 0;
    for (let i = 0; i < points.length; i++) {
      const [x, y, z, w] = points[i]!;
      const seed = seeds[i % seeds.length]!;
      checksum += noise2D(seed, x, y) + noise3D(seed, x, y, z) + noise4D(seed, x, y, z, w);
    }
    return { ms: performance.now() - started, checksum };
  }

  for (let i = 0; i < 2; i++) for (const which of order) run(which);
  const trials = Object.fromEntries(order.map(which => [which, [] as number[]]));
  let checksum: number | undefined;
  for (let i = 0; i < 7; i++) {
    for (const which of i % 2 === 0 ? order : [...order].reverse()) {
      const result = run(which);
      if (checksum !== undefined && checksum !== result.checksum) throw new Error("Sample checksums differ");
      checksum = result.checksum;
      trials[which]!.push(result.ms);
    }
  }
  const medianMs = Object.fromEntries(order.map(which => [which, [...trials[which]!].sort((a, b) => a - b)[3]]));
  console.log(JSON.stringify({ cpu: cpus()[0]?.model, bun: Bun.version, calls, seedCount: count,
    checksum, medianMs, trials }, null, 2));
}
