import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/freeze.jsx", import.meta.url));
const remotionEntry = true;
test("bare Remotion Freeze import resolves through the scoped facade", async () => {
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "HoldClock", folder: [], width: 64, height: 48, fps: 12, durationInFrames: 6 },
  ]);
});

if (process.env.RENDRIX_ENGINE) test("native Freeze holds one subtree, respects its parent range and bypasses inactive freezing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rendrix-freeze-"));
  try {
    const out = join(directory, "hold.mp4"), rawFrames = join(directory, "hold.rgba");
    await render({ input, remotionEntry, renderer: "cpu", out, rawFrames });
    const raw = await readFile(rawFrames), stride = 64 * 48 * 4;
    const black = [0, 0, 0, 255], red = [255, 0, 0, 255], green = [0, 255, 0, 255];
    const blue = [0, 0, 255, 255], yellow = [255, 255, 0, 255], cyan = [0, 255, 255, 255];
    const expectFramesAt = (x: number, y: number, colors: number[][]) => {
      colors.forEach((color, frame) => {
        const pos = frame * stride + (y * 64 + x) * 4;
        expect([...raw.subarray(pos, pos + 4)]).toEqual(color);
      });
    };
    expect(raw.length).toBe(stride * 6);
    expectFramesAt(32, 24, [black, green, green, red, green, black]);
    expectFramesAt(3, 3, [black, red, yellow, green, blue, black]);
    expectFramesAt(60, 3, [black, cyan, cyan, cyan, cyan, black]);
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 25000);

if (process.env.RENDRIX_ENGINE) test("native export freezes video pixels and mutes embedded audio, then resumes at timeline time", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rendrix-freeze-media-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const child = async (args: string[]) => {
    const process = Bun.spawn([ffmpeg, "-v", "error", ...args], { stdout: "pipe", stderr: "inherit" });
    const bytes = await new Response(process.stdout).arrayBuffer();
    expect(await process.exited).toBe(0);
    return bytes;
  };
  try {
    const clip = join(directory, "av.mp4"), out = join(directory, "clip.mp4"), rawFrames = join(directory, "clip.rgba");
    await child(["-f", "lavfi", "-i", "color=red:s=64x48:r=10:d=0.8",
      "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=0.8",
      "-vf", "drawbox=x=0:y=0:w=64:h=48:c=blue:t=fill:enable='gte(n,1)'",
      "-af", "volume=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip]);
    const scene = fileURLToPath(new URL("./fixtures/remotion-scope/freeze-media.jsx", import.meta.url));
    const result = await render({ input: scene, publicDir: directory, remotionEntry, renderer: "cpu", out, rawFrames });
    expect(result.probe.streams[0].nb_read_frames).toBe("6");
    const raw = await readFile(rawFrames);
    expect(raw.length).toBe(64 * 48 * 4 * 6);
    const sample = (frame: number) => {
      const index = (frame * 64 * 48 + 24 * 64 + 32) * 4;
      return raw[index] > raw[index + 2] ? "red" : "blue";
    };
    expect(Array.from({ length: 6 }, (_, frame) => sample(frame))).toEqual(["red", "blue", "red", "red", "blue", "blue"]);
    const pcm = new Float32Array(await child(["-i", out, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"]));
    const power = (frame: number) => {
      const middle = frame * 4800 + 2400;
      return pcm.subarray(middle - 1000, middle + 1000).reduce((sum, value) => sum + value * value, 0) / 2000;
    };
    for (const frame of [0, 1, 4, 5]) expect(power(frame)).toBeGreaterThan(0.01);
    for (const frame of [2, 3]) expect(power(frame)).toBeLessThan(0.0001);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 45000);
