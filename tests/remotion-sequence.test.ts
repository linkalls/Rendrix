import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/sequence.jsx", import.meta.url));
const remotionEntry = true;

test("the bare-import trim clock still lists the composition duration", async () => {
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "TrimClock", folder: [], width: 64, height: 48, fps: 12, durationInFrames: 6 },
  ]);
});

if (process.env.RENDRIX_ENGINE) test("native sequence trim preserves mount ranges and cascades child frame offsets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-"));
  try {
    const raw = join(dir, "sequence.rgba"), out = join(dir, "sequence.mp4");
    await render({ input, remotionEntry, renderer: "cpu", out, rawFrames: raw });
    const bytes = await readFile(raw), stride = 64 * 48 * 4;
    const expected = [
      [255, 255, 255, 255], [0, 0, 255, 255], [0, 255, 0, 255], [255, 0, 0, 255],
      [0, 0, 0, 255], [0, 0, 0, 255],
    ];
    expect(bytes.length).toBe(stride * expected.length);
    for (const [i, color] of expected.entries()) {
      const pixel = i * stride + (24 * 64 + 32) * 4;
      expect([...bytes.subarray(pixel, pixel + 4)]).toEqual(color);
    }
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);
