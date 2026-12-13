import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalTextMeasurer } from "../packages/rendrix/src/remotion-layout-utils";

const font = resolve(process.env.RENDRIX_JAPANESE_TEST_FONT ?? "/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf");
const engine = resolve(process.env.RENDRIX_ENGINE ?? "target/debug/rendrix-engine");
const baselineFile = resolve(process.argv[2] ?? "no-baseline");
if (!existsSync(font) || !existsSync(engine) || !existsSync(baselineFile)) {
  throw new Error("Usage: RENDRIX_ENGINE=... RENDRIX_JAPANESE_TEST_FONT=... bun benchmarks/japanese-fit-cache.ts BASELINE_TS");
}
const before = (await import(pathToFileURL(baselineFile).href)).createLocalTextMeasurer as typeof createLocalTextMeasurer;
const oldFit = before(() => font, engine).fitTextOnNLines;
const newFit = createLocalTextMeasurer(() => font, engine).fitTextOnNLines;
const japanese = [
  "「日本書紀」が編纂された時代を答えなさい。",
  "白鳳文化と天平文化の美術の違いを説明しなさい。",
  "法隆寺金堂と薬師寺東塔を文化期に分けて答えなさい。",
  "平等院鳳凰堂の阿弥陀如来と仏師を答えなさい。",
];
const latin = ["Early Japanese culture", "Match the era to the temple", "Review the dates", "Explain the distinction"];
const common = { fontFamily: "IPAGothic", maxBoxWidth: 430, maxLines: 3, maxFontSize: 27 };
const iterations = 30_000;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
const warmResults = [];
for (const wrap of ["japanese", "japanese-character", undefined] as const) {
  const cases = (wrap ? japanese : latin).map(text => ({ ...common, text, wrap }));
  for (const options of cases) {
    if (JSON.stringify(oldFit(options)) !== JSON.stringify(newFit(options))) throw new Error("Caption fit output changed");
  }
  const reference: number[] = [], candidate: number[] = [];
  function time(fit: typeof oldFit) {
    let checksum = 0;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      const result = fit(cases[i % cases.length]);
      checksum += result.fontSize + (result.lines[0]?.length ?? 0);
    }
    return { ms: performance.now() - start, checksum };
  }
  for (let round = -2; round < 7; round++) {
    const [base, next] = round % 2 ? [time(newFit), time(oldFit)].reverse() : [time(oldFit), time(newFit)];
    if (!base || !next || base.checksum !== next.checksum) throw new Error("Caption fit checksum changed");
    if (round >= 0) { reference.push(base.ms); candidate.push(next.ms); }
  }
  warmResults.push({ wrap: wrap ?? "ascii", beforeMs: median(reference), afterMs: median(candidate),
    speedup: median(reference) / median(candidate), rawBeforeMs: reference, rawAfterMs: candidate });
}

await mkdir("artifacts", { recursive: true });
const scratch = await mkdtemp(resolve("artifacts/fit-cache-bench-"));
const parent = resolve("packages/rendrix/src/remotion-layout-utils.ts");
const entry = join(scratch, "scene.tsx");
const length = 120;
const nativeArgs = { ...process.env, RENDRIX_ENGINE: engine, RENDRIX_STATIC_CACHE: "0", RENDRIX_FRAME_LOOKAHEAD: "0" };
function run(args: string[]) {
  const result = Bun.spawnSync(args, { env: nativeArgs, stdout: "pipe", stderr: "pipe",
    timeout: 60_000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" });
  if (!result.success) throw new Error(result.stderr.toString() || "Could not run " + args[0]);
  return result.stdout.toString();
}

try {
  await Bun.write(entry, `
import { Composition, useCurrentFrame } from "rendrix";
import { createLocalTextMeasurer as baseline } from ${JSON.stringify(baselineFile)};
import { createLocalTextMeasurer as cacheFirst } from ${JSON.stringify(parent)};
const font = ${JSON.stringify(font)};
export const fonts = [font];
export const config = {width:480,height:270,fps:30,durationInFrames:${length}};
const oldFit = baseline(() => font).fitTextOnNLines;
const newFit = cacheFirst(() => font).fitTextOnNLines;
const questions = ${JSON.stringify(japanese)};
function Quiz({ cache }) {
  const frame = useCurrentFrame();
  const wrap = frame < 60 ? "japanese" : "japanese-character";
  const { fontSize, lines } = (cache ? newFit : oldFit)({
    ...${JSON.stringify(common)}, maxBoxWidth: 388, text: questions[Math.floor(frame / 30)], wrap,
  });
  return <div style={{width:480,height:270,backgroundColor:"#1A202C",color:"white",padding:36,fontFamily:"IPAGothic"}}>
    <div>日本史</div>
    <div style={{fontSize,marginTop:30}}>{lines.map((line, i) => <div key={i}>{line}</div>)}</div>
    <div style={{width:frame + 1,height:4,backgroundColor:"#7DD3FC",marginTop:20}}/>
  </div>;
}
export const root = () => <Composition id="Quiz" component={Quiz} {...config} defaultProps={{cache:false}}/>;
`);
  const reference: number[] = [], candidate: number[] = [];
  let expectedHash = "";
  for (let trial = -1; trial < 3; trial++) {
    for (const cached of (trial % 2 === 0 ? [false, true] : [true, false])) {
      const out = join(scratch, (cached ? "after" : "before") + `-${trial}.mp4`);
      const start = performance.now();
      run([process.execPath, resolve("packages/rendrix/src/cli.ts"), "render", entry, "--out", out,
        "--renderer", "cpu", "--composition", "Quiz", "--props", JSON.stringify({cache:cached}), "--muted"]);
      const elapsed = performance.now() - start;
      const hash = run([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out, "-map", "0:v:0",
        "-pix_fmt", "yuv420p", "-f", "hash", "-hash", "sha256", "-"]).trim();
      if (!/^SHA256=[a-f\d]{64}$/u.test(hash) || (expectedHash && expectedHash !== hash)) throw new Error("Decoded quiz pixels changed");
      expectedHash = hash;
      if (trial >= 0) (cached ? candidate : reference).push(elapsed);
    }
  }
  const data = {
    Bun: Bun.version,
    warm: { iterations, warmups: 2, trials: 7, results: warmResults },
    export: { width:480, height:270, fps:30, frames:length, warmups:1, trials:3, decodedHash:expectedHash,
      beforeMs:median(reference), afterMs:median(candidate), ratio:median(reference) / median(candidate),
      rawBeforeMs:reference, rawAfterMs:candidate },
  };
  const report = JSON.stringify(data, null, 2);
  await Bun.write("artifacts/japanese-fit-cache-results.json", report + "\n");
  console.log(report);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
