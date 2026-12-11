import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { selectRoot } from "../../packages/rendrix/src/compositions";
import { frameHtml } from "../../packages/rendrix/src/index";
import { withRemotionRoot } from "../../packages/rendrix/src/remotion-entry";
import { render } from "../../packages/rendrix/src/render";

const input = fileURLToPath(new URL("../fixtures/remotion-scope/flat-axis-rotation.jsx", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "rendrix-flat-axis-browser-"));
function run(command: string[]) {
  const p = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  if (!p.success) throw new Error(`${command[0]} failed: ${p.stderr.toString().slice(-1500)}`);
  return p.stdout;
}

try {
  const id = "FlatAxis";
  const rawFrames = join(dir, "preencode.rgba");
  await render({input, composition:id, remotionEntry:true, renderer:"cpu", out:join(dir, "card.mp4"), rawFrames});
  const raw = Buffer.from(await Bun.file(rawFrames).arrayBuffer());
  await withRemotionRoot(input, async root => {
    const {info, component, props} = await selectRoot(root, id, undefined);
    const {width, height, durationInFrames} = info;
    const stride = width * height * 4;
    if (raw.length !== stride * durationInFrames) throw new Error("Native frame count differs");
    const chrome = process.env.CHROME_BIN ?? "google-chrome";
    let compared = 0;
    for (let frame = 0; frame < durationInFrames; frame++) {
      const html = join(dir, `frame-${frame}.html`), png = join(dir, `frame-${frame}.png`);
      await Bun.write(html, frameHtml(component, info, frame, props));
      run([chrome, "--headless", "--disable-dev-shm-usage", "--no-first-run", "--hide-scrollbars",
        ...(process.env.RENDRIX_CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
        "--force-device-scale-factor=1", "--window-size=640,360", "--user-data-dir=" + join(dir, "profile"),
        "--screenshot=" + png, pathToFileURL(html).href]);
      const expected = run([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", png,
        "-vf", `crop=${width}:${height}:0:0`, "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "pipe:1"]);
      if (expected.length !== stride) throw new Error("Chrome screenshot dimensions differ");
      const actual = raw.subarray(frame * stride, (frame + 1) * stride);
      for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const at = (y * width + x) * 4;
        const color = expected.readUInt32LE(at);
        // Allow rasterizer-specific antialiasing within one pixel of a shape boundary.
        const inside = [-1, 0, 1].every(dy =>
          [-1, 0, 1].every(dx => color === expected.readUInt32LE(at + (dy * width + dx) * 4)));
        if (!inside) continue;
        if (actual.readUInt32LE(at) !== color)
          throw new Error(`Flat-axis color differs from Chrome at frame ${frame}, (${x}, ${y})`);
        compared++;
      }
    }
    if (compared < width * height * durationInFrames * 0.85) throw new Error("Too few stable browser pixels");
    console.log(`Flat CSS axis rotations: ${compared} interior pixels matched Chrome across ${durationInFrames} frames`);
  }, {isRendering:true});
} finally {
  await rm(dir, { recursive: true, force: true });
}
