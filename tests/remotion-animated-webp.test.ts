import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveEngine, withPreviewSession } from "../packages/rendrix/src/render";

// Original lossless animation with opaque color subrectangles and a
// conflicting opaque ANIM background hint. Browser disposal is transparent.
const webp = Buffer.from("UklGRuQAAABXRUJQVlA4WAoAAAACAAAATwAAJwAAQU5JTQYAAABQeLT/AABBTk1GKAAAAAIAAAUAAAoAAAoAAGQAAANWUDhMDwAAAC8KgAIABxD9j/4HIqL/AQBBTk1GKAAAAAsAAAUAAAoAAAoAAMgAAAFWUDhMDwAAAC8KgAIAB9D/iP4HIqL/AQBBTk1GKAAAABQAAAUAAAoAAAoAAJYAAAFWUDhMDwAAAC8KgAIABxDR//4HIqL/AQBBTk1GKAAAAB0AAAUAAAoAAAoAAPoAAABWUDhMEAAAAC8KgAIAB9D//kf/AxHR/wA=", "base64");
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const engine = process.env.RENDRIX_ENGINE;

test.skipIf(!engine)("WebP worker checks decoded budget and frame shape before writing PNGs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-worker-"));
  try {
    const worker = await resolveEngine(engine);
    const run = (bytes: Buffer, budget: number) => Bun.spawnSync([worker, "decode-animated-webp", String(budget)], {
      stdin: bytes, stdout: "pipe", stderr: "pipe", cwd: dir,
    });
    const zero = Buffer.from(webp);
    zero.fill(0, zero.indexOf("ANMF") + 20, zero.indexOf("ANMF") + 23);
    const badRect = Buffer.from(webp);
    badRect[badRect.indexOf("ANMF") + 9] = 255;
    for (const [payload, budget, expected] of [
      [webp, 4 * 80 * 40 * 4 - 1, "budget exceeded"],
      [zero, 4 * 80 * 40 * 4, "positive frame delays"],
      [badRect, 4 * 80 * 40 * 4, "outside its canvas"],
      [webp.subarray(0, -1), 4 * 80 * 40 * 4, "bounded animated WebP"],
    ] as const) {
      const result = run(payload, budget);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(expected);
      expect(await readdir(dir)).toEqual([]);
    }
    const result = run(webp, 4 * 80 * 40 * 4);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(JSON.parse(result.stdout.toString())).toEqual({
      width: 80, height: 40, ends: [100_000,300_000,450_000,700_000],
    });
    expect((await readdir(dir)).sort()).toEqual(["frame-0001.png","frame-0002.png","frame-0003.png","frame-0004.png"]);
    const first = await readFile(join(dir, "frame-0001.png"));
    expect([first.readUInt32BE(16), first.readUInt32BE(20)]).toEqual([80,40]);
    expect(run(webp, 4 * 80 * 40 * 4).exitCode).not.toBe(0);
    expect((await readFile(join(dir, "frame-0001.png"))).equals(first)).toBe(true);
    for (const name of await readdir(dir)) await rm(join(dir,name));
    const short = Buffer.from(webp);
    let offset = 0;
    for (const delay of [1,10,20,21]) {
      offset = short.indexOf("ANMF", offset) + 8;
      short.writeUIntLE(delay, offset + 12, 3);
    }
    const shortResult = run(short, 4 * 80 * 40 * 4);
    if (shortResult.exitCode !== 0) throw new Error(shortResult.stderr.toString());
    expect(JSON.parse(shortResult.stdout.toString()).ends).toEqual([1000,11000,31000,52000]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

const fixture = `
import { AbsoluteFill, AnimatedImage, Composition, registerRoot, staticFile } from "remotion";
import asset from "./アニメ #1.webp";
const modes = ["loop","pause-after-finish","clear-after-finish"];
function Scene() {
 return <AbsoluteFill style={{backgroundColor:"#778899"}}>{modes.map((loopBehavior,i)=>
   <div key={i} style={{position:"absolute",top:0,left:i*80}}>
    <AnimatedImage src={i===0?asset:staticFile("別名.webp")} width={80} height={40} loopBehavior={loopBehavior}/>
   </div>)}</AbsoluteFill>;
}
registerRoot(()=><Composition id="Webp" component={Scene} width={240} height={40} fps={100} durationInFrames={143}/>);
`;

test.skipIf(!engine)("animated WebP uses the selected native engine, preserves disposal and follows the modern clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-render-"));
  try {
    const entry = join(dir,"entry.jsx"), publicDir = join(dir,"public");
    await mkdir(publicDir);
    await Promise.all([writeFile(entry, fixture), writeFile(join(dir,"アニメ #1.webp"), webp),
      writeFile(join(publicDir,"別名.webp"), webp)]);
    const raw = join(dir,"frames.rgba"), mp4 = join(dir,"video.mp4");
    const missing = join(dir, "deliberately-missing-engine");
    const p = Bun.spawnSync([process.execPath, cli, "render", entry, mp4, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", publicDir, "--engine", pathToFileURL(engine!).href, "--frames", "0-71", "--raw-frames", raw, "--muted"], {
      env: { ...process.env, RENDRIX_ENGINE: missing }, stdout: "pipe", stderr: "pipe",
    });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    expect(JSON.parse(p.stdout.toString()).probe.streams[0]).toMatchObject({ nb_read_frames: "72" });
    const pixels = await readFile(raw);
    expect(pixels.length).toBe(240 * 40 * 4 * 72);
    const cell = (frame: number, panel: number) => [9,27,45,63].map((x,i) => {
      const off = ((frame * 40 + 15) * 240 + 80 * panel + x) * 4;
      const rgb = [...pixels.subarray(off, off + 4)];
      if (rgb[0] === 119 && rgb[1] === 136 && rgb[2] === 153 && rgb[3] === 255) return ".";
      const expected = [[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,0,255]][i]!;
      expect(rgb.every((value,j) => Math.abs(value - expected[j]!) <= 1)).toBe(true);
      return "RGBY"[i];
    }).join("");
    for (const [frame, states] of [
      [0,["R...","R...","R..."]], [4,["R...","R...","R..."]], [5,[".G..",".G..",".G.."]],
      [20,["..B.","..B.","..B."]], [38,["...Y","...Y","...Y"]], [70,["R...","...Y","...Y"]], [71,["R...","...Y","...."]],
    ] as const) expect([0,1,2].map(i=>cell(frame,i))).toEqual([...states]);
    await withPreviewSession({ input: entry, engine: engine!, remotionEntry: true, renderer: "cpu", publicDir }, async preview => {
      const images: Buffer[] = [];
      for (const [i, frame] of [71,5,70,5].entries()) {
        const out = join(dir,`preview-${i}.png`);
        await preview.seek({frame,out});
        images.push(await readFile(out));
      }
      expect(images[1]!.equals(images[3]!)).toBe(true);
      expect(images[0]!.equals(images[2]!)).toBe(false);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
