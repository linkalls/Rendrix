import { createPreviewRefresh, type PreviewGeneration } from "./preview-refresh-worker.ts";

const allowedAsset = /^(?:preview\.mp4|captions\.vtt|caption-cues\.json|subtitle\/(?:0|[1-9][0-9]?)\.(?:vtt|json)|source-frame\/(?:0|[1-9][0-9]{0,9})\.png)$/;
const keptHeaders = ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control"];
const commonHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const missing = () => new Response(null, { status: 404, headers: commonHeaders });
const unavailable = () => new Response(null, { status: 502, headers: commonHeaders });
const toolbar = `<p><button id="refresh-preview" type="button">Render updated preview</button>
<span id="refresh-preview-status" role="status"></span></p><script>
(() => {
  const button = document.querySelector("#refresh-preview");
  const status = document.querySelector("#refresh-preview-status");
  const supportedRate = (rate) => Number.isFinite(rate) && rate >= 0.25 && rate <= 2;
  // A new generation has a fresh media element. Restore only review settings,
  // not transport state or a selection loop whose source range may be gone.
  document.addEventListener("DOMContentLoaded", () => {
    const params = new URLSearchParams(location.search);
    const video = document.querySelector("video");
    const loop = document.querySelector("#loop-range");
    const pick = document.querySelector("#caption-track-select");
    const key = params.get("previewTrack");
    if (pick && /^[a-f0-9]{64}$/.test(key ?? "")) {
      const matches = Array.from(pick.options).filter(option => option.dataset.trackKey === key);
      if (matches.length === 1 && pick.value !== matches[0].value) {
        pick.value = matches[0].value;
        pick.dispatchEvent(new Event("change"));
      }
    }
    const captions = document.querySelector("#caption-visible");
    const captionFlag = params.get("previewCaptions");
    if (captions && (captionFlag === "0" || captionFlag === "1")) {
      captions.checked = captionFlag === "1";
      captions.dispatchEvent(new Event("change"));
    }
    const rate = Number(params.get("previewSpeed"));
    if (video && supportedRate(rate)) video.playbackRate = rate;
    if (loop && (params.get("previewLoop") === "1" || params.get("previewLoop") === "0")) {
      loop.checked = params.get("previewLoop") === "1";
      loop.dispatchEvent(new Event("change"));
    }
  }, { once: true });
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = "Rendering updated preview. The previous render is still available.";
    try {
      const response = await fetch("../../refresh", { method: "POST" });
      if (!response.ok) throw new Error("Refresh failed");
      const { path } = await response.json();
      // The old preview stays interactive during rebuild; restore the latest displayed frame.
      const visibleFrame = /^Source frame ([0-9]+) /.exec(document.querySelector("#frame-position")?.textContent ?? "");
      const next = new URL(location.href);
      next.pathname = path;
      // The old subsection bookmark wins over a single-frame bookmark on load.
      // Refresh intentionally preserves the latest playhead, not the old range.
      next.searchParams.delete("frame-in");
      next.searchParams.delete("frame-out");
      if (visibleFrame) next.searchParams.set("frame", visibleFrame[1]);
      const rate = document.querySelector("video")?.playbackRate;
      if (supportedRate(rate)) next.searchParams.set("previewSpeed", String(rate));
      else next.searchParams.delete("previewSpeed");
      const loop = document.querySelector("#loop-range");
      if (loop) next.searchParams.set("previewLoop", loop.checked ? "1" : "0");
      const trackKey = document.querySelector("#caption-track-select")?.selectedOptions[0]?.dataset.trackKey;
      if (/^[a-f0-9]{64}$/.test(trackKey ?? "")) next.searchParams.set("previewTrack", trackKey);
      else next.searchParams.delete("previewTrack");
      const captions = document.querySelector("#caption-visible");
      if (captions) next.searchParams.set("previewCaptions", captions.checked ? "1" : "0");
      else next.searchParams.delete("previewCaptions");
      location.replace(next);
    } catch {
      button.disabled = false;
      status.textContent = "Could not rebuild. The previous render is still here; check the terminal and retry.";
    }
  });
})();
</script>`;

export async function withPreviewRefreshSite<T>(
  build: (signal: AbortSignal) => Promise<PreviewGeneration>,
  use: (url: URL) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const refresh = createPreviewRefresh(build);
  const prefix = "/" + crypto.randomUUID() + "/";
  let nextId = 0;
  const ids = new WeakMap<PreviewGeneration, number>();
  const generationPath = (gen: PreviewGeneration) => {
    let id = ids.get(gen);
    if (id === undefined) { id = ++nextId; ids.set(gen, id); }
    return prefix + "g/" + id + "/";
  };
  const abort = () => { void refresh.close().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await refresh.rebuild();
    signal.throwIfAborted();
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request, host) {
        const address = new URL(request.url);
        if (signal.aborted || address.origin !== host.url.origin || !address.pathname.startsWith(prefix)) return missing();
        const route = address.pathname.slice(prefix.length);
        if (route === "refresh" && request.method === "POST") {
          if (request.headers.get("Origin") !== host.url.origin || request.body !== null) return missing();
          host.timeout(request, 0);
          try { return Response.json({ path: generationPath(await refresh.rebuild()) }, { headers: commonHeaders }); }
          catch (error) {
            console.error("Could not rebuild preview:", error);
            return Response.json({ error: "Could not rebuild preview" }, { status: 500, headers: commonHeaders });
          }
        }
        if (request.method !== "GET" && request.method !== "HEAD") return missing();
        if (!route && request.method === "GET" && refresh.current) {
          return new Response(null, { status: 302, headers: { ...commonHeaders,
            Location: generationPath(refresh.current) + address.search } });
        }
        const match = /^g\/([1-9][0-9]{0,14})\/(.*)$/.exec(route);
        if (!match) return missing();
        const id = Number(match[1]), asset = match[2]!;
        const gen = [refresh.current, refresh.prior].find(item => item && ids.get(item) === id);
        if (!gen || (asset ? !allowedAsset.test(asset) : request.method !== "GET")) return missing();
        if (asset.startsWith("source-frame/")) host.timeout(request, 0);
        const headers = new Headers();
        const range = request.headers.get("Range");
        if (range && asset === "preview.mp4") headers.set("Range", range);
        try {
          const response = await fetch(new URL(asset, gen.url), {
            method: request.method, headers, redirect: "error", signal: request.signal,
          });
          if (!asset && response.ok) {
            const body = await response.text();
            if (!body.includes('<main id="preview">')) return unavailable();
            return new Response(body.replace('<main id="preview">', '<main id="preview">' + toolbar), {
              headers: { ...commonHeaders, "Content-Type": "text/html; charset=utf-8" },
            });
          }
          const responseHeaders = new Headers(commonHeaders);
          for (const key of keptHeaders) {
            const value = response.headers.get(key);
            if (value !== null) responseHeaders.set(key, value);
          }
          return new Response(response.body, { status: response.status, headers: responseHeaders });
        } catch { return unavailable(); }
      },
    });
    try { return await use(new URL(prefix, server.url)); }
    finally { await server.stop(true); }
  } finally {
    signal.removeEventListener("abort", abort);
    await refresh.close();
  }
}
