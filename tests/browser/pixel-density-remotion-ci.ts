import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderStill as remotionStill, selectComposition } from "@remotion/renderer";
import { VERSION } from "remotion";
import { renderStill } from "../../packages/rendrix/src/render";

const input = fileURLToPath(new URL("../fixtures/remotion-scope/pixel-density.jsx", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "rendrix-pixel-density-reference-"));
const browserExecutable = process.env.CHROME_BIN ?? "google-chrome";
function pixels(path: string) {
  const p = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", path,
    "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "pipe:1"], {stdout:"pipe",stderr:"pipe", timeout:20_000});
  if (!p.success) throw new Error(p.stderr.toString());
  return p.stdout;
}

try {
  const serveUrl = await bundle({entryPoint:input, outDir:join(dir,"bundle")});
  const composition = await selectComposition({serveUrl,id:"Density",browserExecutable});
  for (const scale of [0.5, 1, 1.5, 2]) {
    const native = join(dir,`native-${scale}.png`), reference = join(dir,`remotion-${scale}.png`);
    await renderStill({input,composition:{id:composition.id},renderer:"cpu",scale,frame:1,output:native});
    await remotionStill({serveUrl,composition,browserExecutable,scale,frame:1,output:reference});
    const actual = pixels(native), expected = pixels(reference);
    const width = 64 * scale, height = 48 * scale;
    if (actual.length !== width * height * 4 || !actual.equals(expected)) {
      const offset = 4 * (width * 12 * scale + 36 * scale);
      throw new Error(`Pixel density at ${scale}× differs from Remotion ${VERSION}: ${[...actual.subarray(offset,offset+4)]} vs ${[...expected.subarray(offset,offset+4)]}`);
    }
  }
  console.log(`Pixel density: complete RGBA equality with Remotion ${VERSION} at 0.5×, 1×, 1.5× and 2×`);
} finally {
  await rm(dir,{recursive:true,force:true});
}
