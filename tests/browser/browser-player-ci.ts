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
  // Front-loaded sample tables and multiple addressable keyframes let Chrome
  // decode frame zero while the later paused seek truly awaits network bytes.
  const seekMovie = join(out, "paused-seek.mp4");
  const seekEncoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg",
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=3",
    "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-g", "15", "-bf", "0",
    "-movflags", "+faststart", seekMovie,
  ]);
  if (seekEncoded.exitCode !== 0) throw new Error(seekEncoded.stderr.toString());
  const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE ?? "ffprobe",
    "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,pos", "-of", "json", seekMovie]);
  if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
  const cutoff = Number(JSON.parse(probe.stdout.toString()).packets.find(
    (packet: { pts_time: string }) => Number(packet.pts_time) >= 0.75)?.pos);
  const seekBytes = await readFile(seekMovie);
  if (!Number.isSafeInteger(cutoff) || cutoff <= 0 || cutoff >= seekBytes.length)
    throw new Error("Could not locate partial MP4 response boundary");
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
  const controlsReady = Promise.withResolvers<void>();
  const spaceReady = Promise.withResolvers<void>();
  const enterPreviewFullscreen = Promise.withResolvers<void>();
  const exitPreviewFullscreen = Promise.withResolvers<void>();
  // Hold the actual HTTP response until the browser has observed a pending play.
  const gates = new Map(["ready", "paused", "replaced", "failed", "quickbuffer", "slowbuffer", "cancelbuffer", "controlbuffer", "initialload", "loadingfatal", "pausedseek"].map(
    name => [name, Promise.withResolvers<void>()],
  ));
  const enterFullscreenButton = Promise.withResolvers<void>();
  const exitFullscreenButton = Promise.withResolvers<void>();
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
          const partial = gate[2] === "pausedseek";
          if (!partial) await latch.promise;
          if (gate[2] === "failed" || gate[2] === "loadingfatal") return new Response(null, { status: 404 });
          const headers = new Headers({
            "Content-Type": "video/mp4", "Cache-Control": "no-store", "Accept-Ranges": "bytes",
          });
          const bytes = partial ? seekBytes : movieBytes;
          const range = request.headers.get("range");
          const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
          const start = range ? (match ? Number(match[1]) : NaN) : 0;
          const end = match?.[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
          if (!Number.isSafeInteger(start) || start > end) {
            headers.set("Content-Range", `bytes */${bytes.length}`);
            return new Response(null, { headers, status: 416 });
          }
          if (range) headers.set("Content-Range", `bytes ${start}-${end}/${bytes.length}`);
          headers.set("Content-Length", String(end - start + 1));
          const status = range ? 206 : 200;
          if (!partial || end < cutoff)
            return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { headers, status });
          let canceled = false;
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              if (start < cutoff) controller.enqueue(new Uint8Array(bytes.subarray(start, cutoff)));
              void latch.promise.then(() => {
                if (canceled) return;
                controller.enqueue(new Uint8Array(bytes.subarray(Math.max(start, cutoff), end + 1)));
                controller.close();
              });
            },
            cancel() { canceled = true; },
          }), { headers, status });
        }
        return new Response(null, { status: 405 });
      }
      switch (path) {
        case "/": return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/snapshot": return new Response(snapshotPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/cut-snapshot": return new Response(cutSnapshot, { headers: { "Content-Type": "text/html; charset=utf-8" } });
        case "/player-en.vtt": return new Response(
          "WEBVTT\n\n00:00:00.025 --> 00:00:00.065\nHeian culture review\n",
          { headers: { "Content-Type": "text/vtt; charset=utf-8" } },
        );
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
        case "/click-control-ready":
        case "/space-control-ready":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          (path === "/click-control-ready" ? controlsReady : spaceReady).resolve();
          return new Response(null, { status: 204 });
        case "/enter-preview-fullscreen":
        case "/exit-preview-fullscreen":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          (path === "/enter-preview-fullscreen" ? enterPreviewFullscreen : exitPreviewFullscreen).resolve();
          return new Response(null, { status: 204 });
        case "/enter-fullscreen-button":
        case "/exit-fullscreen-button":
          if (request.method !== "POST") return new Response(null, { status: 405 });
          (path === "/enter-fullscreen-button" ? enterFullscreenButton : exitFullscreenButton).resolve();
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
    const whenReady = (ready: Promise<void>, gesture: () => Promise<void>) =>
      Promise.race([ready.then(() => true), finished.promise.then(() => false),
        chrome.exited.then(() => false)]).then(async ready => {
        if (ready) await gesture();
      });
    try {
      const [status, stdout, stderr] = await Promise.all([
        chrome.exited, new Response(chrome.stdout).text(), new Response(chrome.stderr).text(),
        whenReady(fullscreenReady.promise, () => runFullscreenGesture(profile, server.url.href)),
        whenReady(controlsReady.promise, () => runPreviewGesture(profile, server.url.href, "click")),
        whenReady(spaceReady.promise, () => runPreviewGesture(profile, server.url.href, "space")),
        whenReady(enterPreviewFullscreen.promise, () => runPreviewGesture(profile, server.url.href, "double")),
        whenReady(exitPreviewFullscreen.promise, () => runPreviewGesture(profile, server.url.href, "double")),
        whenReady(enterFullscreenButton.promise, () => runPreviewGesture(profile, server.url.href, "click", "Enter fullscreen")),
        whenReady(exitFullscreenButton.promise, () => runPreviewGesture(profile, server.url.href, "click", "Exit fullscreen")),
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
  console.log("PASS: Chromium timeline, real H.264 pixels, fullscreen, controlled HTTP playback/paused-seek buffering and delayed posters, failed MP4 recovery, trimmed snapshot jumps, speed, pitch, audio and stored volume, bounded MP4 playback, paused/ended posters, fitted layout scale, Japanese WebVTT on decoded frame clock, native click and Space on custom playback, throttled progress events, and rewind");
} finally {
  await rm(out, { recursive: true, force: true });
}

type CdpReply = { id?: number; error?: unknown; result?: { exceptionDetails?: unknown; result?: { value?: unknown } } };

async function withCdp(profile: string, pageUrl: string, callback: (send: (method: string, params: object) => Promise<CdpReply["result"]>) => Promise<void>) {
  const port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]!.trim();
  if (!/^\d{1,5}$/.test(port)) throw new Error("No Chromium debug port");
  const listing = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
  const tabs = await listing.json() as { url: string; webSocketDebuggerUrl: string }[];
  const tab = tabs.find(target => target.url === pageUrl);
  if (!tab) throw new Error("Local Chromium test page not found");
  const websocket = new WebSocket(tab.webSocketDebuggerUrl);
  let next = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Chromium debug connection timed out")), 4000);
      websocket.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
      websocket.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Chromium debug connection failed")); }, { once: true });
    });
    await callback((method, params) => new Promise((resolve, reject) => {
      const id = ++next;
      const onMessage = (event: MessageEvent) => {
        const response = JSON.parse(String(event.data)) as CdpReply;
        if (response.id !== id) return;
        cleanup();
        if (response.error || response.result?.exceptionDetails) reject(new Error(method + ": " + JSON.stringify(response)));
        else resolve(response.result);
      };
      const cleanup = () => { clearTimeout(timeout); websocket.removeEventListener("message", onMessage); };
      const timeout = setTimeout(() => { cleanup(); reject(new Error(method + " timed out")); }, 4000);
      websocket.addEventListener("message", onMessage);
      websocket.send(JSON.stringify({ id, method, params }));
    }));
  } finally {
    websocket.close();
  }
}

// Require the actual native fullscreen activation and browser input dispatch,
// not DOM-synthesized click or key events which skip browser default behavior.
function runFullscreenGesture(profile: string, pageUrl: string) {
  return withCdp(profile, pageUrl, async send => {
    await send("Runtime.evaluate", { expression: "window.rendrixFullscreenGesture()", userGesture: true });
  });
}

function runPreviewGesture(profile: string, pageUrl: string, kind: "click" | "space" | "double", label = "Play preview") {
  return withCdp(profile, pageUrl, async send => {
    if (kind === "space") {
      const key = { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
      await send("Input.dispatchKeyEvent", { ...key, type: "keyDown", text: " " });
      await send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
      return;
    }
    const result = await send("Runtime.evaluate", {
      expression: `(() => {
        const button = document.querySelector('#clickable-player button[aria-label="' + ${JSON.stringify(label)} + '"]');
        button.scrollIntoView({block: "center"});
        const box = button.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`,
      returnByValue: true,
    });
    const position = result?.result?.value as { x: number; y: number };
    for (let clickCount = 1; clickCount <= (kind === "double" ? 2 : 1); clickCount++) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { ...position, type, button: "left", clickCount });
      }
    }
  });
}
