import { mountBrowserPlayer } from "./browser-player";

const host = document.querySelector<HTMLElement>("#preview")!;
try {
  const data = await fetch("./metadata");
  if (!data.ok) throw new Error("Could not load preview metadata");
  const { fps, durationInFrames, startFrame = 0, endFrame = durationInFrames,
    initialFrame: configuredFrame = startFrame, initialLoop = false } = await data.json();
  const frameArg = new URL(location.href).searchParams.get("frame");
  const sourceFrame = frameArg && /^[1-9][0-9]*$/.test(frameArg) ? Number(frameArg) - 1 : NaN;
  const initialFrame = Number.isSafeInteger(sourceFrame) && sourceFrame >= startFrame && sourceFrame < endFrame ?
    sourceFrame : configuredFrame;
  const canvas = document.createElement("canvas");
  const save = document.createElement("button");
  save.type = "button";
  save.id = "save-preview-png";
  save.textContent = "Save displayed PNG";
  save.disabled = true;
  let displayed: { blob: Blob; frame: number } | undefined;
  let download: { blob: Blob; url: string; timer: number } | undefined;
  save.addEventListener("click", () => {
    if (!displayed) return;
    const { blob, frame } = displayed;
    const active = download?.blob === blob ? download : undefined;
    const url = active?.url ?? URL.createObjectURL(blob);
    if (active) window.clearTimeout(active.timer);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `frame-${frame + 1}.png`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // Revoke after the browser has started reading the blob. Repeated clicks
    // for this frame reuse the same URL instead of retaining extra copies.
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      if (download?.url === url) download = undefined;
    }, 30_000);
    download = { blob, url, timer };
  });
  const player = mountBrowserPlayer(host, {
    fps, durationInFrames, initialFrame, initialLoop, bounds: { start: startFrame, end: endFrame - 1 }, label: "Rendrix preview",
    async load(frame, signal) {
      const response = await fetch(`./frame/${frame}`, { signal });
      if (!response.ok) throw new Error(`Could not load frame ${frame}`);
      const blob = await response.blob();
      const bitmap = await createImageBitmap(blob);
      if (signal.aborted) {
        bitmap.close();
        signal.throwIfAborted();
      }
      return { bitmap, blob };
    },
    discard: ({ bitmap }) => bitmap.close(),
    display(surface, { bitmap, blob }, frame) {
      try {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
        if (canvas.parentElement !== surface) surface.append(canvas);
        // A seek target is not a displayed frame. Keep the last successful
        // PNG while a new frame is pending; do not re-encode the canvas.
        displayed = { blob, frame };
        save.disabled = false;
      } catch (error) {
        displayed = undefined;
        save.disabled = true;
        throw error;
      } finally {
        bitmap.close();
      }
    },
  });
  player.root.append(save);
  window.addEventListener("pagehide", () => { displayed = undefined; void player.dispose(); }, { once: true });
} catch (error) {
  host.textContent = error instanceof Error ? error.message : "Preview could not start.";
}
