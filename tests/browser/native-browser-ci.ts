import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { nativeFrameFixture } from "./prepare-native-fixture.ts";

const out = await mkdtemp(join(tmpdir(), "rendrix-native-canvas-"));
try {
  const data = await nativeFrameFixture();
  const bundle = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./render-native-fixture.js", import.meta.url))],
    format: "iife", target: "browser",
  });
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error("Native browser fixture did not bundle");
  const js = (await bundle.outputs[0]!.text()).replaceAll(/<\/script/gi, "<\\/script");
  const images = Object.entries(data.frames).map(([frame, value]) =>
    '<img hidden decoding="sync" id="frame-' + frame + '" src="data:image/png;base64,' + value.png + '">',
  ).join("");
  const json = { ...data, frames: Object.fromEntries(Object.entries(data.frames).map(([f, v]) => [f, { rgba: v.rgba }])) };
  const html = '<!doctype html><meta charset=utf-8><div id="host"></div><output id="status">Not run</output>'
    + images + '<script id="fixture-data" type="application/json">' + JSON.stringify(json).replaceAll("<", "\\u003c")
    + '</script><script>' + js + '</script>';
  const file = join(out, "fixture.html");
  await writeFile(file, html);
  // VK_DRIVER_FILES is intentionally invalid for the native CPU proof only.
  const chromeEnv = { ...process.env };
  delete chromeEnv.VK_DRIVER_FILES;
  const result = spawnSync(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless", "--disable-dev-shm-usage", "--no-first-run",
    "--user-data-dir=" + join(out, "profile"), "--timeout=10000", "--dump-dom",
    pathToFileURL(file).href,
  ], { encoding: "utf8", env: chromeEnv, timeout: 25_000, maxBuffer: 2 * 1024 * 1024 });
  if (result.error) throw result.error;
  const pass = '<output id="status">PASS: native preview canvas equals native pre-encode RGBA</output>';
  if (result.status !== 0 || !result.stdout.includes(pass)) {
    const status = result.stdout.match(/<output id="status">(.*?)<\/output>/s)?.[1] ?? "no result";
    throw new Error("Native browser proof failed: " + status + "\n" + result.stderr.slice(-1200));
  }
  console.log("PASS: all browser canvas bytes match native export pre-encode at initial 4, jumps 0→4 and scrub 0→5→4");
} finally {
  await rm(out, { recursive: true, force: true });
}
