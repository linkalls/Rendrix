// Compare this checkout with a built baseline using the same Bun and input scene.
// Usage: bun benchmarks/buffered-frames.ts BASE_REPO BASE_ENGINE CURRENT_ENGINE
import {createHash} from "node:crypto";
import {join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const [baselineRepository, baselineEngine, currentEngine] = Bun.argv.slice(2);
if (!baselineRepository || !baselineEngine || !currentEngine) {
  throw new Error("Pass BASE_REPO BASE_ENGINE CURRENT_ENGINE");
}

const current = await import("../packages/rendrix/src/render");
const baseline: typeof current = await import(pathToFileURL(
  join(resolve(baselineRepository), "packages/rendrix/src/render.ts"),
).href);
const input = fileURLToPath(new URL("../tests/fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
const cases = [
  {label: "baseline", renderFrames: baseline.renderFrames, engine: resolve(baselineEngine), samples: [] as number[]},
  {label: "current", renderFrames: current.renderFrames, engine: resolve(currentEngine), samples: [] as number[]},
];

let expected: string | undefined;
const frameCount = 60;
const width = 1280, height = 720;
async function trial(run: (typeof cases)[number], measured: boolean) {
  const hash = createHash("sha256");
  let seen = 0, bytes = 0;
  const start = performance.now();
  const report = await run.renderFrames({
    input, composition: {id: "Samples"}, renderer: "cpu", outputDir: null,
    engine: run.engine, configOverrides: {width, height}, imageFormat: "png", frameRange: [0, frameCount - 1],
    onFrameBuffer(buffer, sourceFrame) {
      if (sourceFrame !== seen++) throw new Error("Unexpected frame order");
      hash.update(buffer);
      bytes += buffer.length;
    },
  });
  const elapsed = performance.now() - start;
  if (report.frameCount !== frameCount || seen !== frameCount) throw new Error("Unexpected frame count");
  const fingerprint = `${bytes}:${hash.digest("hex")}`;
  expected ??= fingerprint;
  if (fingerprint !== expected) throw new Error("Image output differs");
  if (measured) run.samples.push(elapsed);
}

for (const run of cases) await trial(run, false);
for (let i = 0; i < 5; i++) {
  for (const run of i % 2 ? [...cases].reverse() : cases) await trial(run, true);
}
console.log(JSON.stringify({width, height, frameCount, fingerprint: expected,
  runs: cases.map(({label, samples}) => ({label, samplesMs: samples, medianMs: samples.toSorted((a, b) => a - b)[2]})),
}, null, 2));
