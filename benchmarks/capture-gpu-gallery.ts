/**
 * Capture the exact author-side HTML for a chosen Gallery frame.
 *
 * Usage: bun benchmarks/capture-gpu-gallery.ts --frame 105
 * All assets are generated locally; no external video download is required.
 * The resulting HTML is supplied to the Rust GPU stage-isolation example.
 */
import { parseArgs } from "node:util";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createElement } from "react";
import { frameHtml } from "../packages/rendrix/src/index";
import { WorkloadVideo } from "./workloads";
import { generateAssets } from "./generate-assets";

const { values } = parseArgs({
  args: Bun.argv.slice(2), strict: true,
  options: { frame: { type: "string", default: "105" } },
});
const frame = Number(values.frame);
if (!Number.isSafeInteger(frame) || frame < 0 || frame >= 150) {
  throw new Error("--frame must be an integer from 0 to 149");
}
const assets = resolve("artifacts/performance-assets");
const captures = resolve("artifacts/gpu-stage-captures");
await mkdir(captures, { recursive: true });
await generateAssets(assets);
const config = { width: 1280, height: 720, fps: 30, durationInFrames: 150 };
function Gallery() {
  return createElement(WorkloadVideo, {
    kind: "gallery" as const,
    asset: (index: number) => `../performance-assets/photo-${index}.png`,
  });
}
const html = frameHtml(Gallery, config, frame);
const out = resolve(captures, `gallery-${frame}.html`);
await Bun.write(out, html);
console.log(JSON.stringify({ frame, out, width:config.width,height:config.height,
  html_sha256:new Bun.CryptoHasher("sha256").update(html).digest("hex"),
  note:"Capture only; no hardware GPU is probed by this Bun script" }, null, 2));
