import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render, selectComposition } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/metadata.jsx", import.meta.url));
const remotionEntry = true;

test("an async metadata callback supplies missing values in the default catalog", async () => {
  expect(await listCompositions(input, { remotionEntry })).toEqual([
    { id: "Dynamic", folder: [], width: 64, height: 48, fps: 10, durationInFrames: 2 },
  ]);
});

test("selectComposition resolves scoped metadata from explicit input props", async () => {
  const options = { input, id: "Dynamic", remotionEntry };
  expect(await selectComposition({ ...options, inputProps: { frames: 3, color: "#ff0000" } })).toEqual(
    { id: "Dynamic", folder: [], width: 80, height: 48, fps: 10, durationInFrames: 3 },
  );
  await expect(selectComposition({ ...options, id: "Missing" })).rejects.toThrow("Unknown composition");
  await expect(selectComposition({ ...options, inputProps: { invalid: true } }))
    .rejects.toThrow("H.264 requires even width and height");
});

test("invalid resolved metadata is rejected before starting a render", async () => {
  await expect(render({ input, remotionEntry, inputProps: { invalid: true }, out: "unused.mp4" }))
    .rejects.toThrow("H.264 requires even width and height");
});

if (process.env.RENDRIX_ENGINE) test("resolved input props and duration reach native render frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-metadata-"));
  try {
    const out = join(dir, "dynamic.mp4"), raw = join(dir, "frames.rgba");
    await render({ input, remotionEntry, renderer: "cpu", out, rawFrames: raw,
      inputProps: { frames: 3, color: "#ff0000" } });
    const bytes = await readFile(raw), stride = 80 * 48 * 4;
    expect(bytes.length).toBe(stride * 3);
    for (let i = 1; i <= 3; i += 1) {
      expect([...bytes.subarray(i * stride - 4, i * stride)]).toEqual([255, 0, 0, 255]);
    }
    expect((await readFile(out)).subarray(4, 8).toString()).toBe("ftyp");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);
