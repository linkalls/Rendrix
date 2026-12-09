import { expect, test } from "bun:test";
import { AbsoluteFill, useCurrentFrame } from "rendrix";
import { withComponentPreview } from "rendrix/player";

function Scene({ color }: { color: string }) {
  return <AbsoluteFill style={{ background: useCurrentFrame() === 0 ? color : "blue" }} />;
}

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player host renders input props and frame hooks to a scoped MP4", async () => {
  let src = "";
  await withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
  }, async ({ url, playerProps }) => {
    src = playerProps.src;
    expect(playerProps).toEqual({
      src: new URL("preview.mp4", url).href, compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3,
    });
    const response = await fetch(src);
    expect(response.headers.get("Content-Type")).toBe("video/mp4");
    const decoded = Bun.spawn([
      process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
      "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { stdin: response, stdout: "pipe", stderr: "inherit" });
    const bytes = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
    expect(await decoded.exited).toBe(0);
    const stride = 32 * 32 * 3;
    expect(bytes.length).toBe(stride * 3);
    expect(bytes[0]).toBeGreaterThan(235);
    expect(bytes[2]).toBeLessThan(20);
    expect(bytes[stride]).toBeLessThan(20);
    expect(bytes[stride + 2]).toBeGreaterThan(235);
  });
  await expect(fetch(src)).rejects.toThrow();
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("component Player gets the clip duration but the scene keeps its original clock", async () => {
  await withComponentPreview({
    input: import.meta.path, component: Scene, inputProps: { color: "red" }, renderer: "cpu",
    compositionWidth: 32, compositionHeight: 32, fps: 30, durationInFrames: 3, startFrame: 1, endFrame: 2,
  }, async ({ playerProps }) => {
    expect(playerProps.durationInFrames).toBe(1);
    const response = await fetch(playerProps.src);
    const decoded = Bun.spawn([
      process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", "pipe:0",
      "-map", "0:v:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
    ], { stdin: response, stdout: "pipe", stderr: "inherit" });
    const bytes = new Uint8Array(await new Response(decoded.stdout).arrayBuffer());
    expect(await decoded.exited).toBe(0);
    expect(bytes.length).toBe(32 * 32 * 3);
    expect(bytes[0]).toBeLessThan(20);
    expect(bytes[2]).toBeGreaterThan(235);
  });
}, 30_000);
