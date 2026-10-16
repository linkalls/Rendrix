// Verify that native and every browser workload used byte-identical assets.
import { mkdir } from "node:fs/promises";
export {};
async function sha(path: string) {
  return new Bun.CryptoHasher("sha256").update(await Bun.file(path).arrayBuffer()).digest("hex");
}
const sources: Record<string, string> = { "Roboto.ttf":"assets/Roboto.ttf", "mark.png":"examples/mark.png",
  ...Object.fromEntries([0,1,2,3].map(i => [`photo-${i}.png`, `artifacts/performance-assets/photo-${i}.png`])) };
const assets = [];
for (const [name, path] of Object.entries(sources)) {
  const expected = await sha(path);
  const verified = [];
  for (const workload of ["intro", "typography", "gallery", "dashboard"]) {
    const browserPath = `artifacts/performance/remotion-${workload}/public/${name}`;
    if (await sha(browserPath) !== expected) throw new Error(`Asset mismatch: ${browserPath}`);
    verified.push(browserPath);
  }
  assets.push({ name, native:path, sha256:expected, bytes:Bun.file(path).size, browser_copies:verified });
}
const source = Object.fromEntries(await Promise.all(["examples/intro.tsx", "benchmarks/workloads.tsx", "packages/rendrix/src/index.tsx"]
  .map(async path => [path, await sha(path)])));
await mkdir("docs/performance", { recursive:true });
await Bun.write("docs/performance/assets.json", JSON.stringify({ assets, source }, null, 2));
console.log("Native and browser asset bytes match");
