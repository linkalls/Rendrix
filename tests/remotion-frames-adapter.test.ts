import {expect, test} from "bun:test";
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {renderFrames, renderStill, selectComposition, type RenderFramesCompositionOptions} from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
const inputProps = {blue: 200};

test("composition frames adapter rejects invalid selection and remote or parallel requests", async () => {
  const options = {input, composition: {id: "Samples"}, outputDir: "unused"};
  await expect(renderFrames({...options, frames: [2, 2]})).rejects.toThrow("duplicates");
  await expect(renderFrames({...options, frames: [-1]})).rejects.toThrow("nonnegative integer");
  await expect(renderFrames({...options, frames: []})).rejects.toThrow("nonempty array");
  const both = {...options, frames: [2], frameRange: 4} as unknown as RenderFramesCompositionOptions;
  await expect(renderFrames(both)).rejects.toThrow("not both");
  const parallel = {...options, concurrency: 2} as unknown as RenderFramesCompositionOptions;
  await expect(renderFrames(parallel)).rejects.toThrow("serial");
  const browser = {...options, serveUrl: "https://example.test"};
  await expect(renderFrames(browser)).rejects.toThrow("option: serveUrl");
  await expect(renderFrames({...options, outputDir: "https://example.test"})).rejects.toThrow("local outputDir");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("composition frames adapter matches source numbering, packed ranges and progress", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-frames-adapter-"));
  try {
    const composition = await selectComposition({input, inputProps, id: "Samples", remotionEntry: true});
    const options = {input, composition, inputProps, renderer: "cpu" as const, imageFormat: "png" as const};
    const frames = [101, 2, 10] as const;
    const sparse = join(dir, "sparse");
    const events: number[][] = [];
    const report = await renderFrames({...options, outputDir: sparse, frames, concurrency: 1,
      onFrameUpdate: async (count, frame, ms) => {
        expect(ms).toBeGreaterThanOrEqual(0);
        expect((await readdir(sparse)).length).toBe(count);
        events.push([count, frame]);
      }});
    expect(report).toMatchObject({frameCount: 3, startFrame: 2, endFrame: 102});
    expect(events).toEqual([[1, 2], [2, 10], [3, 101]]);
    expect(frames).toEqual([101, 2, 10]);
    expect((await readdir(sparse)).sort()).toEqual(["element-002.png", "element-010.png", "element-101.png"]);
    const still = await renderStill({...options, frame: 101});
    expect((await readFile(join(sparse, "element-101.png"))).equals(still.buffer!)).toBe(true);

    const packed = join(dir, "packed"), got: number[] = [];
    expect(await renderFrames({...options, outputDir: packed, frameRange: [[2, 3], [110, null]],
      onFrameUpdate: (_count, source) => { got.push(source); }})).toMatchObject({frameCount: 4});
    expect(got).toEqual([2, 3, 110, 111]);
    expect((await readdir(packed)).sort()).toEqual(["element-0.png", "element-1.png", "element-2.png", "element-3.png"]);
    const nested = join(dir, "nested");
    await renderFrames({...options, outputDir: nested, frameRange: [[11, 12]]});
    expect((await readdir(nested)).sort()).toEqual(["element-0.png", "element-1.png"]);
    const contiguous = join(dir, "contiguous");
    await renderFrames({...options, outputDir: contiguous, frameRange: [10, 12], imageSequencePattern: "pick_[frame].[ext]"});
    expect((await readdir(contiguous)).sort()).toEqual(["pick_10.png", "pick_11.png", "pick_12.png"]);

    const jpeg = join(dir, "single");
    expect(await renderFrames({...options, imageFormat: undefined, outputDir: jpeg, frameRange: 101})).toMatchObject({format: "jpeg", frameCount: 1});
    expect(await readdir(jpeg)).toEqual(["element-101.jpeg"]);
    expect([...(await readFile(join(jpeg, "element-101.jpeg"))).subarray(0, 3)]).toEqual([255, 216, 255]);

    const guarded = join(dir, "guarded");
    await mkdir(guarded);
    await writeFile(join(guarded, "keep.txt"), "existing");
    await expect(renderFrames({...options, outputDir: guarded, frames: [2]})).rejects.toThrow("must not already exist");
    expect(await readdir(guarded)).toEqual(["keep.txt"]);
    await expect(renderFrames({...options, outputDir: join(dir, "invalid"), frames: [112]})).rejects.toThrow("durationInFrames");
    expect((await readdir(dir)).includes("invalid")).toBe(false);
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);
