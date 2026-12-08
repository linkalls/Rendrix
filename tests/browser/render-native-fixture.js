// Inputs are generated from the repository's synthetic native composition.
import { mountBrowserPlayer } from "../../packages/rendrix/src/browser-player.ts";
window.addEventListener("load", () => {
void (async () => {
  const input = JSON.parse(document.getElementById("fixture-data").textContent);
  const host = document.getElementById("host");
  const status = document.getElementById("status");
  const pending = new Map();
  const paints = [];
  let player;
  try {
    player = mountBrowserPlayer(host, {
      durationInFrames: input.durationInFrames, fps: input.fps, initialFrame: 4, label: "Native preview",
      async load(frame) {
        const image = document.getElementById("frame-" + frame);
        if (!image?.complete || !image.naturalWidth) throw new Error("Native PNG has not loaded");
        return image;
      },
      display(surface, bitmap, frame) {
        const w = input.width, h = input.height;
        if (bitmap.naturalWidth !== w || bitmap.naturalHeight !== h) throw new Error("PNG size differs from export");
        const canvas = surface.querySelector("canvas") ?? document.createElement("canvas");
        if (!canvas.isConnected) { canvas.width = w; canvas.height = h; surface.append(canvas); }
        const ctx = canvas.getContext("2d", {willReadFrequently:true});
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0);
        const actual = ctx.getImageData(0, 0, w, h).data;
        const expected = atob(input.frames[frame].rgba);
        if (actual.length !== expected.length || actual.some((value, i) => value !== expected.charCodeAt(i))) {
          throw new Error("Native pre-encode RGBA differs at browser frame " + frame);
        }
        paints.push(frame);
        pending.get(frame)?.();
      },
    });
    const scrubber = player.root.querySelector("input");
    const waitFor = frame => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No matching canvas paint for frame " + frame)), 2500);
      pending.set(frame, () => { clearTimeout(timer); pending.delete(frame); resolve(); });
    });
    await waitFor(4);
    const jump = player.root.querySelector("input[type=number]");
    async function jumpTo(value, frame) {
      const ready = waitFor(frame);
      jump.value = String(value);
      jump.form.requestSubmit();
      await ready;
    }
    jump.value = "0";
    if (jump.checkValidity()) throw new Error("Zero is not a UI frame number");
    await jumpTo(1, 0);
    await jumpTo(5, 4);
    for (const frame of [0, 5, 4]) {
      const ready = waitFor(frame);
      scrubber.value = String(frame);
      scrubber.dispatchEvent(new Event("input"));
      await ready;
    }
    if (paints.join(",") !== "4,0,4,0,5,4") throw new Error("Incorrect browser frame order");
    await player.dispose();
    status.textContent = "PASS: native preview canvas equals native pre-encode RGBA";
  } catch (error) {
    await player?.dispose();
    status.textContent = "FAIL: " + error;
  }
})();
}, { once: true });
