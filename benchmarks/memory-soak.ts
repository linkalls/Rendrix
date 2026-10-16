// Correctness/memory soak, not a timed throughput benchmark (sampling adds work).
import "./lock";
import { mkdir } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveEngine } from "../packages/rendrix/src/render";
import { generateAssets } from "./generate-assets";
export {};
const root = resolve("artifacts/performance/memory-soak");
await mkdir(root, { recursive: true });
const assets = resolve("artifacts/performance-assets");
await generateAssets(assets);
const engine = await resolveEngine();
const child = Bun.spawn([engine], { env: { ...process.env }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
async function* responses() {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of child.stdout) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      yield JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
    }
  }
}
const reader = responses();
async function receive() {
  const result = await reader.next();
  if (result.done) throw new Error(`Engine ended early: ${await child.exited}`);
  return result.value;
}
async function send(value: unknown) { child.stdin.write(JSON.stringify(value) + "\n"); await child.stdin.flush(); }
async function memory() {
  if (process.platform === "win32") {
    const probe = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
      `$p=Get-Process -Id ${child.pid}; @{rss_bytes=$p.WorkingSet64; private_bytes=$p.PrivateMemorySize64; handles=$p.HandleCount} | ConvertTo-Json -Compress`], { stdout: "pipe", stderr: "inherit" });
    const value = JSON.parse(await new Response(probe.stdout).text());
    if (await probe.exited !== 0) throw new Error("Memory sampling failed");
    return value;
  }
  if (process.platform === "linux") {
    const status = await Bun.file(`/proc/${child.pid}/status`).text();
    const rollup = await Bun.file(`/proc/${child.pid}/smaps_rollup`).text();
    return { rss_bytes: Number(status.match(/VmRSS:\s+(\d+)/)?.[1]) * 1024,
      private_bytes: [...rollup.matchAll(/Private_(?:Clean|Dirty):\s+(\d+)/g)].reduce((sum, match) => sum + Number(match[1]) * 1024, 0) };
  }
  throw new Error("Memory soak sampling supports Windows and Linux");
}
const samples: any[] = [];
try {
  await send({ width:128,height:128,fps:30,frames:12000,renderer:"cpu",out:`${root}/soak.mp4`,
    base_url:pathToFileURL(assets+sep).href });
  if (!(await receive()).ready) throw new Error("Missing ready response");
  for (let frame = 0; frame < 12000; frame++) {
    await send({ frame, html:`<style>body{margin:0;font-family:Roboto}</style><img src='photo-${frame%4}.png' width='64' height='64'><p style='color:rgb(${frame%256},80,120)'>${frame}</p>` });
    if ((await receive()).frame !== frame) throw new Error("Incorrect frame acknowledgement");
    if ((frame+1)%1000 === 0) samples.push({ frame:frame+1,...await memory() });
  }
  await child.stdin.end();
  const metrics = await receive();
  if (!metrics.complete || await child.exited !== 0) throw new Error("Incomplete soak export");
  const growth = samples.at(-1).private_bytes - samples[0].private_bytes;
  const report = { date:new Date().toISOString(), frames:12000, samples, private_growth_after_1000_bytes:growth,
    guard_bytes:16*1024*1024, metrics, rust_resources:child.resourceUsage(),
    boundary:"128px CPU export, changing text/style and rotating four 512px assets; samples add overhead; plateau guard is not a heap-leak proof" };
  await Bun.write(`${root}/results.json`, JSON.stringify(report, (_, value) => typeof value === "bigint" ? Number(value) : value, 2));
  if (metrics.resource_cache.entries !== 4 || metrics.resource_cache.misses !== 4 || growth > report.guard_bytes)
    throw new Error("Cache or private-memory plateau guard failed; inspect raw report");
  console.log(`${root}/results.json`);
} finally {
  if (child.exitCode === null) { child.kill(); await child.exited; }
}
