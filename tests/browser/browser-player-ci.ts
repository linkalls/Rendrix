import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// Run the actual DOM/canvas fixture with bundled browser-targeted source. No HTTP server.
const out = await mkdtemp(join(tmpdir(), "rendrix-browser-player-"));
try {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./browser-player-fixture.js", import.meta.url))],
    target: "browser", format: "iife",
  });
  if (!built.success || built.outputs.length !== 1) throw new Error("Browser fixture did not bundle");
  const js = await built.outputs[0]!.text();
  // Only trusted repository source is inlined here; no user-supplied media or markup.
  const html = '<!doctype html><body><div id="a"><i>host</i></div><div id="b"></div>'
    + '<output id="status">Fixture did not start.</output><script>'
    + js.replaceAll(/<\/script/gi, "<\\/script") + '</script>';
  const fixture = join(out, "fixture.html");
  await writeFile(fixture, html);
  const result = spawnSync(process.env.CHROME_BIN ?? "google-chrome", [
    "--headless", "--disable-dev-shm-usage", "--no-first-run",
    "--user-data-dir=" + join(out, "profile"), "--dump-dom", pathToFileURL(fixture).href,
  ], { encoding: "utf8", timeout: 20_000 });
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.includes('data-result="PASS"')) {
    throw new Error("Chromium fixture did not pass: " + result.stderr.slice(-1024) + "\n" + result.stdout.slice(-2048));
  }
  console.log("PASS: Chromium canvas pixels, stale scrub, rejection/retry, last frame, loop toggle, independent teardown and MP4 Player rate and frame callbacks");
} finally {
  await rm(out, { recursive: true, force: true });
}
