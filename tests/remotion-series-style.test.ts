import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-series/index.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped series preserves wrapper CSS, inline positions, frozen local frames and the following cut", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-style-"));
  const media = join(dir, "scene.mp4");
  const raw = join(dir, "scene.rgba");
  try {
    const child = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
      "--out", media, "--raw-frames", raw], { stdout: "ignore", stderr: "pipe" });
    const [error, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (exit !== 0) throw Error(error);
    const bytes = await readFile(raw);
    const stride = 64 * 48 * 4;
    expect(bytes.length).toBe(stride * 6);
    const black = [0, 0, 0, 255], blue = [0, 0, 255, 255], green = [0, 255, 0, 255];
    for (let frame = 0; frame < 6; frame++) for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
      const first = frame < 3 && x >= 8 && x < 24 && y >= 4 && y < 16;
      const second = frame >= 4 && x >= 28 && x < 44 && y >= 8 && y < 20;
      const expected = first ? blue : second ? frame === 4 ? green : blue : black;
      const offset = frame * stride + (y * 64 + x) * 4;
      if (expected.some((c, index) => bytes[offset + index] !== c)) {
        throw Error(`Wrong pixel on frame ${frame} at ${x},${y}: ${[...bytes.subarray(offset, offset + 4)]}`);
      }
    }
    expect((await readFile(media)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped series rejects props that would otherwise be silently ignored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-series-invalid-"));
  try {
    for (const [mode, message] of [["invalid-rate", "Series playbackRate must be positive and finite"],
      ["fractional-item", "Series.Sequence durationInFrames / playbackRate must be a safe whole parent-frame span"],
      ["wrapperless", "Series.Sequence style and className require layout"]]) {
      const out = join(dir, mode + ".mp4");
      await expect(render({ input, remotionEntry: true, renderer: "cpu", out, inputProps: { mode } })).rejects.toThrow(message);
      expect(await Bun.file(out).exists()).toBe(false);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
