import { mountBrowserPlayer } from "./browser-player";
import { createPreviewFrameTimeline, formatPreviewExportFrames } from "./preview-frame-timeline";

const host = document.querySelector<HTMLElement>("#preview")!;
try {
  const data = await fetch("./metadata");
  if (!data.ok) throw new Error("Could not load preview metadata");
  const { fps, durationInFrames, startFrame = 0, endFrame = durationInFrames,
    initialFrame: configuredFrame = startFrame, initialLoop = false, sourceRanges } = await data.json();
  const timeline = sourceRanges ? createPreviewFrameTimeline(sourceRanges) : undefined;
  const toIndex = (frame: number) => timeline ? timeline.toIndex(frame) :
    Number.isSafeInteger(frame) && frame >= startFrame && frame < endFrame ? frame : undefined;
  const toSource = (frame: number) => timeline ? timeline.toSource(frame) : frame;
  const frameArg = new URL(location.href).searchParams.get("frame");
  const sourceFrame = frameArg && /^[1-9][0-9]*$/.test(frameArg) ? Number(frameArg) - 1 : NaN;
  const initialFrame = toIndex(sourceFrame) ?? toIndex(configuredFrame);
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
  const exportLabel = document.createElement("label");
  const exportArg = document.createElement("input");
  exportLabel.textContent = "Export range (zero-based): ";
  exportArg.id = "preview-export-frames";
  exportArg.type = "text";
  exportArg.readOnly = true;
  exportArg.size = 32;
  exportArg.spellcheck = false;
  exportLabel.append(exportArg);
  const kept = sourceRanges ?? [{ startFrame, endFrame }];
  const player = mountBrowserPlayer(host, {
    fps, durationInFrames: timeline?.length ?? durationInFrames, initialFrame, initialLoop,
    bounds: timeline ? undefined : { start: startFrame, end: endFrame - 1 },
    frameLabels: timeline ? { sourceDuration: durationInFrames, toSource, toIndex } : undefined,
    label: "Rendrix preview",
    onRangeChange({ start, end }) {
      exportArg.value = "--frames " + formatPreviewExportFrames(kept, toSource(start), toSource(end));
    },
    async load(frame, signal) {
      const response = await fetch(`./frame/${toSource(frame)}`, { signal });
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
        displayed = { blob, frame: toSource(frame) };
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
  player.root.append(save, exportLabel);
  window.addEventListener("pagehide", () => { displayed = undefined; void player.dispose(); }, { once: true });
} catch (error) {
  host.textContent = error instanceof Error ? error.message : "Preview could not start.";
}
