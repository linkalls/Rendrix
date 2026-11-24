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
