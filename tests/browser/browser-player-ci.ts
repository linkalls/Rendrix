import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { snapshotPageBody } from "../../packages/rendrix/src/preview-snapshot-page";

const out = await mkdtemp(join(tmpdir(), "rendrix-browser-player-"));
try {
  const built = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./browser-player-fixture.js", import.meta.url))],
    target: "browser", format: "iife",
  });
  if (!built.success || built.outputs.length !== 1) throw new Error("Browser fixture did not bundle");
  const js = await built.outputs[0]!.text();

  // Red, green and blue markers, then a yellow tail long enough to play and pause.
  // Use real H.264
  // decode and seek in the React fixture; no network media or generated binary in git.
  const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], ...Array.from({ length: 87 }, () => [255, 255, 0])];
  const rgb = Uint8Array.from(colors.flatMap(color => Array.from({ length: 32 * 32 }, () => color).flat()));
  const movie = join(out, "frames.mp4");
  // Give the preview a real AAC stream for its audio preference checks.
  const encoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg",
    "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x32",
    "-framerate", "30", "-i", "pipe:0", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3",
    "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-shortest",
    "-c:v", "libx264", "-threads", "1", "-g", "4",
    "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", movie,
  ], { stdin: rgb });
  if (encoded.exitCode !== 0) throw new Error(encoded.stderr.toString());
  const movieBytes = await readFile(movie);
  const mp4 = movieBytes.toString("base64");
  const snapshotPage = '<!doctype html><meta charset="utf-8">' +
    snapshotPageBody(30, 10, colors.length).replace("./preview.mp4", "data:video/mp4;base64," + mp4);
  const cutSnapshot = '<!doctype html><meta charset="utf-8">' +
    snapshotPageBody(30, 10, colors.length, 11, false, [
      {startFrame: 0, title: "First"}, {startFrame: 2, title: "After cut"},
    ], false, [{startFrame: 10, endFrame: 12}, {startFrame: 35, endFrame: 123}])
      .replace("./preview.mp4", "data:video/mp4;base64," + mp4);
  const html = '<!doctype html><meta charset="utf-8"><body><div id="a"><i>host</i></div><div id="b"></div>'
    + '<output id="status" data-media="' + mp4 + '">Fixture did not start.</output>'
    + '<script defer src="/fixture.js"></script><img hidden src="/wait-for-tests">';
  const profile = join(out, "profile");
  const finished = Promise.withResolvers<void>();
  const fullscreenReady = Promise.withResolvers<void>();
  // Hold the actual HTTP response until the browser has observed a pending play.
  const gates = new Map(["ready", "paused", "replaced", "failed", "quickbuffer", "slowbuffer", "cancelbuffer"].map(
    name => [name, Promise.withResolvers<void>()],
  ));
  let lastPhase = "initializing";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const gate = /^\/(delayed|release)\/([a-z]+)$/.exec(path);
      const latch = gate && gates.get(gate[2]!);
      if (gate && latch) {
        if (gate[1] === "release" && request.method === "POST") {
          latch.resolve();
          return new Response(null, { status: 204 });
        }
        if (gate[1] === "delayed" && request.method === "GET") {
          await latch.promise;
          if (gate[2] === "failed") return new Response(null, { status: 404 });
          const headers = new Headers({
            "Content-Type": "video/mp4", "Cache-Control": "no-store", "Accept-Ranges": "bytes",
          });
          const range = request.headers.get("range");
          if (!range) {
            headers.set("Content-Length", String(movieBytes.length));
            return new Response(new Uint8Array(movieBytes), { headers });
          }
          const match = /^bytes=(\d+)-(\d*)$/.exec(range);
          const start = match ? Number(match[1]) : NaN;
          const end = match?.[2] ? Math.min(Number(match[2]), movieBytes.length - 1) : movieBytes.length - 1;
          if (!Number.isSafeInteger(start) || start > end) {
            headers.set("Content-Range", `bytes */${movieBytes.length}`);
            return new Response(null, { headers, status: 416 });
          }
          headers.set("Content-Range", `bytes ${start}-${end}/${movieBytes.length}`);
          headers.set("Content-Length", String(end - start + 1));
          return new Response(new Uint8Array(movieBytes.subarray(start, end + 1)), { headers, status: 206 });
        }
        return new Response(null, { status: 405 });
      }
      switch (path) {
        case "/": return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/snapshot": return new Response(snapshotPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/cut-snapshot": return new Response(cutSnapshot, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/player-ja.vtt": return new Response(
          "WEBVTT\n\n00:00:00.025 --> 00:00:00.065\n弘仁・貞観文化 &lt;復習&gt;\n",
          { headers: { "Content-Type": "text/vtt; charset=utf-8" } },
        );
        case "/fixture.js": return new Response(js, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
        // Keep load (and --dump-dom) pending until asynchronous video assertions settle.
        case "/wait-for-tests": await finished.promise; return new Response(null, { status: 204 });
        case "/fullscreen-ready":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          fullscreenReady.resolve();
          return new Response(null, { status: 204 });
        case "/phase":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          lastPhase = await request.text();
          return new Response(null, { status: 204 });
        case "/finished":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          finished.resolve();
          return new Response(null, { status: 204 });
        default: return new Response(null, { status: 404 });
      }
    },
  });
  try {
    const chrome = Bun.spawn([process.env.CHROME_BIN ?? "google-chrome",
      "--headless", "--disable-dev-shm-usage", "--no-first-run", "--mute-audio",
      "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
      "--user-data-dir=" + profile, "--dump-dom", server.url.href,
    ], { stdout: "pipe", stderr: "pipe" });
    // The full fixture has multiple real decode/seek phases. Healthy hosted
    // runs can spend roughly 35 seconds here; keep a global guard without
    // racing the normal runner variance or shortening individual assertions.
    const budgetMs = 60_000;
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      chrome.kill();
    }, budgetMs);
    try {
      const [status, stdout, stderr] = await Promise.all([
        chrome.exited, new Response(chrome.stdout).text(), new Response(chrome.stderr).text(),
        Promise.race([fullscreenReady.promise.then(() => true), finished.promise.then(() => false),
          chrome.exited.then(() => false)]).then(async ready => {
          if (ready) await runFullscreenGesture(profile, server.url.href);
        }),
      ]);
      if (status !== 0 || !stdout.includes('data-result="PASS"')) {
        const outcome = stdout.match(/<output[^>]*>(.*?)<\/output>/s)?.[1] ??
          (timedOut ? `Chrome exceeded its ${budgetMs / 1000}s deadline` : `Chrome exited with status ${status} without a result`);
        throw new Error("Chromium fixture did not pass (" + lastPhase + "): " + outcome + "\n" + stderr.slice(-1024));
      }
    } finally {
      clearTimeout(deadline);
      if (chrome.exitCode === null) chrome.kill();
    }
  } finally {
    finished.resolve();
    for (const latch of gates.values()) latch.resolve();
    await server.stop(true);
  }
  console.log("PASS: Chromium timeline, real H.264 pixels, fullscreen, controlled HTTP buffering and delayed posters, failed MP4 recovery, trimmed snapshot jumps, speed, pitch, audio and stored volume, bounded MP4 playback, paused/ended posters, fitted layout scale, Japanese WebVTT on decoded frame clock, throttled progress events, and rewind");
} finally {
  await rm(out, { recursive: true, force: true });
}

// The real browser requires user activation for fullscreen. Give it only to the
// local test page via CDP instead of mocking the Fullscreen API in the fixture.
async function runFullscreenGesture(profile: string, pageUrl: string) {
  const port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]!.trim();
  if (!/^\d{1,5}$/.test(port)) throw new Error("No Chromium debug port");
  const listing = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
  const tabs = await listing.json() as { url: string; webSocketDebuggerUrl: string }[];
  const tab = tabs.find(target => target.url === pageUrl);
  if (!tab) throw new Error("Fullscreen test page not found");
  const websocket = new WebSocket(tab.webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Fullscreen trigger timed out")), 4000);
      const settle = (error?: Error) => { clearTimeout(timeout); error ? reject(error) : resolve(); };
      websocket.addEventListener("open", () => websocket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: "window.rendrixFullscreenGesture()", userGesture: true },
      })), { once: true });
      websocket.addEventListener("message", event => {
        const response = JSON.parse(String(event.data));
        if (response.id !== 1) return;
        if (response.error || response.result?.exceptionDetails)
          settle(new Error("Browser could not invoke fullscreen test: " + JSON.stringify(response)));
        else settle();
      });
      websocket.addEventListener("error", () => settle(new Error("Chromium debug connection failed")), { once: true });
      websocket.addEventListener("close", () => settle(new Error("Chromium debug connection closed")), { once: true });
    });
  } finally {
    websocket.close();
  }
}
