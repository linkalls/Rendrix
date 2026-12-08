import { mountBrowserPlayer } from "./browser-player";

const host = document.querySelector<HTMLElement>("#preview")!;
try {
  const data = await fetch("./metadata");
  if (!data.ok) throw new Error("Could not load preview metadata");
  const { fps, durationInFrames } = await data.json();
  const frameArg = new URL(location.href).searchParams.get("frame");
  const parsedFrame = frameArg && /^[1-9][0-9]*$/.test(frameArg) ? Number(frameArg) : 0;
  const initialFrame = Number.isSafeInteger(parsedFrame) && parsedFrame <= durationInFrames ?
    Math.max(0, parsedFrame - 1) : 0;
  const canvas = document.createElement("canvas");
  const player = mountBrowserPlayer(host, {
    fps, durationInFrames, initialFrame, label: "Rendrix preview",
    async load(frame, signal) {
      const response = await fetch(`./frame/${frame}`, { signal });
      if (!response.ok) throw new Error(`Could not load frame ${frame}`);
      const bitmap = await createImageBitmap(await response.blob());
      if (signal.aborted) {
        bitmap.close();
        signal.throwIfAborted();
      }
      return bitmap;
    },
    discard: bitmap => bitmap.close(),
    display(surface, bitmap) {
      try {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
        if (canvas.parentElement !== surface) surface.append(canvas);
      } finally {
        bitmap.close();
      }
    },
  });
  window.addEventListener("pagehide", () => { void player.dispose(); }, { once: true });
} catch (error) {
  host.textContent = error instanceof Error ? error.message : "Preview could not start.";
}
