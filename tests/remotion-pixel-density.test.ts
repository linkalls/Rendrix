import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useCurrentScale, usePixelDensity } from "../packages/rendrix/src/index";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { renderFrames, renderMedia, renderStill, selectComposition, withPreviewSession } from "../packages/rendrix/src/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/pixel-density.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("density and scale opt into a 1× fallback outside a frame", () => {
  for (const hook of [usePixelDensity, useCurrentScale]) {
    const Probe = ({fallback}: {fallback: boolean}) => hook({dontThrowIfOutsideOfRemotion:fallback});
    expect(() => renderToStaticMarkup(createElement(Probe, {fallback:false}))).toThrow("within a Rendrix frame");
    expect(renderToStaticMarkup(createElement(Probe, {fallback:true}))).toBe("1");
  }
});

test("scoped hooks work across MP4, still, sequence, and bidirectional PNG preview", async () => {
  const id = "Density";
  expect((await checkCompatibility(input)).issues).toEqual([]);
  const composition = await selectComposition({input, id, remotionEntry:true});
  expect(composition).toMatchObject({width:64, height:48, fps:10, durationInFrames:4});
  if (!process.env.RENDRIX_ENGINE) return;
  const dir = await mkdtemp(join(tmpdir(), "rendrix-density-"));
  try {
    const common = {input, remotionEntry:true, composition:id, renderer:"cpu"} as const;
    let doubleRaw: Buffer | undefined;
    for (const [scale, muted, color] of [
      [1, false, [0,255,0,255]], [0.5, true, [0,0,255,255]],
      [1.5, false, [255,0,0,255]], [2, true, [255,255,255,255]],
    ] as const) {
      const out = join(dir, `density-${scale}.mp4`), rawFrames = join(dir, `density-${scale}.rgba`);
      const args = [process.execPath, cli, "render", input, id, out, "--remotion-entry",
        "--renderer", "cpu", "--raw-frames", rawFrames, ...(scale === 1 ? [] : ["--scale", String(scale)]),
        ...(muted ? ["--muted"] : [])];
      const p = Bun.spawnSync(args, {stdout:"pipe", stderr:"pipe", timeout:20_000});
      if (!p.success) throw new Error(p.stderr.toString());
      const W = 64 * scale, H = 48 * scale;
      expect(JSON.parse(p.stdout.toString()).probe.streams[0]).toMatchObject({width:W,height:H,nb_read_frames:"4"});
      const raw = await readFile(rawFrames);
      expect(raw.length).toBe(4 * W * H * 4);
      const at = (frame: number, x: number, y: number) => {
        const offset = 4 * ((frame * H + y) * W + x);
        return [...raw.subarray(offset, offset+4)];
      };
      const black = [0,0,0,255];
      expect([at(0,36*scale,12*scale),at(1,36*scale,12*scale),at(2,36*scale,12*scale),
        at(3,36*scale,12*scale),at(1,32*scale-1,12*scale)]).toEqual([black,[...color],[...color],black,black]);
      if (scale === 2) doubleRaw = raw;
    }
    // The API forwards the same density and does not expose it as layout size.
    const still = await renderStill({input, composition, renderer:"cpu", scale:2, frame:1});
    const png = still.buffer!;
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([128,96]);
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const decoded = Bun.spawnSync([ffmpeg,"-v","error","-i","pipe:0","-pix_fmt","rgba",
      "-threads","1","-f","rawvideo","pipe:1"],{stdin:png,stdout:"pipe",stderr:"pipe"});
    if (!decoded.success) throw new Error(decoded.stderr.toString());
    const stride = 128 * 96 * 4;
    expect(decoded.stdout.equals(doubleRaw!.subarray(stride,2*stride))).toBe(true);
    const sequence = join(dir,"frames");
    await renderFrames({...common,out:sequence,scale:2,startFrame:1,endFrame:3});
    expect((await readFile(join(sequence,"frame-000001.png"))).equals(png)).toBe(true);
    await withPreviewSession({...common,scale:2},async preview => {
      for (const [index,frame] of [2,1,2].entries()) {
        const out = join(dir,`seek-${index}.png`);
        expect((await preview.seek({out,frame})).frame).toBe(frame);
        expect((await readFile(out)).equals(png)).toBe(true);
      }
    });
    const apiPath = join(dir,"api.mp4");
    const viaApi = await renderMedia({input,composition,renderer:"cpu",scale:0.5,
      muted:true,codec:"h264",frameRange:1,outputLocation:apiPath});
    expect(viaApi.probe.streams[0]).toMatchObject({width:32,height:24,nb_read_frames:"1"});
    const apiPixels = Bun.spawnSync([ffmpeg,"-v","error","-i",apiPath,"-pix_fmt","rgba",
      "-threads","1","-f","rawvideo","pipe:1"],{stdout:"pipe",stderr:"pipe"});
    if (!apiPixels.success) throw new Error(apiPixels.stderr.toString());
    const center = (32 * 8 + 20) * 4;
    const [r,g,b] = apiPixels.stdout.subarray(center, center+3);
    expect(r!).toBeLessThan(35); expect(g!).toBeLessThan(35); expect(b!).toBeGreaterThan(215);
    console.log("Pixel density: 0.5×/1×/1.5×/2× MP4; matching 2× still, image sequence and preview pixels");
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 45_000);
