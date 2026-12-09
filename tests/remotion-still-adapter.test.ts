import {expect, test} from "bun:test";
import {chmod, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {renderStill, selectComposition, type RenderStillCompositionOptions} from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-still-adapter/index.jsx", import.meta.url));
const inputProps = {color: "#0044ff"};

test("composition still adapter rejects browser-only options and bad outputs before rendering", async () => {
  const args = {input, composition: {id: "Thumbnail"}};
  const browserOptions = {...args, serveUrl: "http://example.test/"};
  await expect(renderStill(browserOptions)).rejects.toThrow("Unsupported native renderStill option: serveUrl");
  await expect(renderStill({...args, input: "https://example.test/entry.jsx"})).rejects.toThrow("trusted local");
  await expect(renderStill({...args, output: "https://example.test/image.png"})).rejects.toThrow("local path");
  await expect(renderStill({...args, composition: {id: ""}})).rejects.toThrow("composition id");
  const unsupported = {...args, imageFormat: "pdf"} as unknown as RenderStillCompositionOptions;
  await expect(renderStill(unsupported)).rejects.toThrow("png, jpeg, or webp");
  await expect(renderStill({...args, signal: AbortSignal.abort(new Error("stop still"))})).rejects.toThrow("stop still");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("composition still adapter returns PNG, JPEG and WebP buffers or writes a local file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-test-still-adapter-"));
  try {
    const composition = await selectComposition({input, id: "Thumbnail", remotionEntry: true, inputProps});
    expect(composition).toMatchObject({width: 36, durationInFrames: 4});
    const args = {input, composition, inputProps, frame: -1, scale: 2, renderer: "cpu" as const};
    const png = await renderStill(args);
    expect(png.contentType).toBe("image/png");
    expect(Buffer.isBuffer(png.buffer)).toBe(true);
    expect([png.buffer!.readUInt32BE(16), png.buffer!.readUInt32BE(20)]).toEqual([72, 40]);
    expect(png.buffer!.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const out = join(dir, "still.png");
    expect(await renderStill({...args, output: out})).toEqual({buffer: null, contentType: "image/png"});
    expect((await readFile(out)).equals(png.buffer!)).toBe(true);
    const jpeg = await renderStill({...args, imageFormat: "jpeg", jpegQuality: 72, output: null});
    expect(jpeg.contentType).toBe("image/jpeg");
    expect([...jpeg.buffer!.subarray(0, 3)]).toEqual([255, 216, 255]);
    const jpegPath = join(dir, "still.jpg");
    await renderStill({...args, imageFormat: "jpeg", jpegQuality: 72, output: jpegPath});
    expect(jpeg.buffer).toEqual(await readFile(jpegPath));
    const webp = await renderStill({...args, imageFormat: "webp"});
    expect(webp.contentType).toBe("image/webp");
    expect(webp.buffer!.subarray(8, 12).toString()).toBe("WEBP");
    const webpPath = join(dir, "still.webp");
    await renderStill({...args, imageFormat: "webp", output: webpPath});
    expect(webp.buffer).toEqual(await readFile(webpPath));
    await expect(renderStill({...args, frame: -5})).rejects.toThrow("Still frame must be");
    await writeFile(out, "keep");
    await expect(renderStill({...args, output: out, overwrite: false})).rejects.toThrow();
    expect(await readFile(out, "utf8")).toBe("keep");
    const oldApi = await renderStill({input, out: join(dir, "old.png"), remotionEntry: true, renderer: "cpu"});
    expect(oldApi).toMatchObject({complete: true, width: 36, height: 20, frame: 0});
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);

test.skipIf(process.platform !== "linux")("buffered stills reject a short payload and stop stalled native output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-still-pipe-"));
  const engine = join(dir, "worker");
  const pidFile = join(dir, "pid");
  const args = { input, composition: {id: "Thumbnail"}, renderer: "cpu", inputProps, engine } as const;
  const stub = `#!/bin/sh
[ "$1" = "still-buffer" ] || exit 2
IFS= read -r request
case "$request" in *'"out":null'*) ;; *) exit 3 ;; esac
printf '%s\n' '{"complete":true,"frame":0,"width":36,"height":20,"format":"png","byte_length":4}'
printf "abc"
`;
  try {
    await writeFile(engine, stub);
    await chmod(engine, 0o755);
    await expect(renderStill(args)).rejects.toThrow("Truncated preview image");
    await writeFile(engine, stub + `printf '%s\n' "$$" > "${pidFile}"\nexec sleep 90\n`);
    await expect(renderStill({...args, timeoutMs: 750})).rejects.toThrow("timed out waiting for still engine completion");
    const pid = Number((await readFile(pidFile, "utf8")).trim());
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 10000);
