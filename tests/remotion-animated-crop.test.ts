import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { edgeCropPath } from "../packages/rendrix/src/edge-crop";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
// Two original solid-color RGBA frames (red/blue), 100ms each.
const clip = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAQAAAACAAAAAAAAAAAAAEACgAA6K2c7QAAABhJREFUeJxj/M/A8J+BAsBEieZRAwaLAQAZeQIOVRIhnQAAABpmY1RMAAAAAQAAABAAAAAIAAAAAAAAAAAAAQAKAABz3nY5AAAAHGZkQVQAAAACeJxjZGD4/5+BAsBEieZRAwaLAQAXewIOC5gDxAAAAABJRU5ErkJggg==", "base64");

const fixture = `
import { AbsoluteFill, AnimatedImage, Composition, registerRoot, staticFile, useCurrentFrame } from "remotion";
function Scene({invalid}) {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{background: "#223344"}}>
    <AnimatedImage src={staticFile("overlay.apng")} width={48} height={32} fit="contain"
      style={{position: "absolute", left: 8, top: 8, ...(invalid === "style" ? {clipPath: "circle(50%)"} : {})}}
      cropLeft={invalid === "ratio" ? -0.1 : [0.25, 0.5, 0.95][frame]}
      cropRight={0.125} cropTop={0.25} cropBottom={0.25}/>
    <div style={{position: "absolute", left: 56, top: 8, width: 8, height: 32, background: "lime"}}/>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Reveal" component={Scene} width={64} height={48} fps={10} durationInFrames={3}
  defaultProps={{invalid: null}}/>);
`;

test("edge crop validates ratios and leaves zero crops unset", () => {
  expect(edgeCropPath("AnimatedImage", {})).toBeUndefined();
  expect(edgeCropPath("AnimatedImage", { cropTop: .25, cropRight: .125 }))
    .toBe("polygon(0% 25%, 87.5% 25%, 87.5% 100%, 0% 100%)");
  expect(() => edgeCropPath("AnimatedImage", { cropBottom: NaN })).toThrow("AnimatedImage crop ratios");
  expect(() => edgeCropPath("AnimatedImage", { cropLeft: 1.01 })).toThrow("AnimatedImage crop ratios");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("AnimatedImage reveals APNG without moving layout and exports cropped MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-animated-crop-"));
  try {
    const entry = join(dir, "entry.jsx"), out = join(dir, "reveal.mp4"), raw = join(dir, "reveal.rgba");
    await Promise.all([writeFile(entry, fixture), writeFile(join(dir, "overlay.apng"), clip)]);
    const args = [process.execPath, cli, "render", entry, "Reveal", out, "--remotion-entry", "--renderer", "cpu", "--public-dir", dir, "--muted"];
    const run = (...suffix: string[]) => Bun.spawnSync([...args, ...suffix], { stdout: "pipe", stderr: "pipe" });
    for (const [invalid, message] of [["ratio", "AnimatedImage crop ratios"], ["style", "AnimatedImage crop cannot be combined"]] as const) {
      const bad = run("--props", JSON.stringify({ invalid }));
      expect(bad.success).toBe(false);
      expect(bad.stderr.toString()).toContain(message);
    }
    const result = run("--raw-frames", raw);
    if (!result.success) throw new Error(result.stderr.toString());
    expect(JSON.parse(result.stdout.toString()).probe.streams[0]).toMatchObject({ width: 64, height: 48, nb_read_frames: "3" });
    const bytes = await readFile(raw);
    const rgba = (buffer: Buffer, f: number, x: number, y: number) => {
      const offset = ((f * 48 + y) * 64 + x) * 4;
      return [...buffer.subarray(offset, offset + 4)];
    };
    const bg = [34, 51, 68, 255], red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
    const check = (buffer: Buffer, tolerance: number) => {
      expect(buffer.length).toBe(64 * 48 * 4 * 3);
      for (const [f, x, y, color] of [
        [0, 16, 24, bg], [0, 24, 24, red], [0, 46, 24, red], [0, 53, 24, bg],
        [0, 40, 13, bg], [0, 40, 18, red], [0, 40, 34, bg],
        [1, 24, 24, bg], [1, 40, 24, blue], [2, 40, 24, bg], [2, 60, 24, [0, 255, 0, 255]],
      ] as const) expect(rgba(buffer, f, x, y).every((value, i) => Math.abs(value - color[i]!) <= tolerance)).toBe(true);
    };
    check(bytes, 0);
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-threads", "1",
      "-i", out, "-an", "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "pipe:1"],
    { stdout: "pipe", stderr: "pipe" });
    if (!decoded.success) throw new Error(decoded.stderr.toString());
    check(decoded.stdout, 22);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
