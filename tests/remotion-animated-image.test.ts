import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { animatedFrameIndex, apngTimeline } from "../packages/rendrix/src/remotion-apng";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { withPreviewSession } from "../packages/rendrix/src/render";

// Original four-color animation created with Pillow: keep, restore to
// background and restore to previous, as APNG and as GIF.
const apng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAYAAABpYH0BAAAACGFjVEwAAAAEAAAAAHzNZtAAAAAaZmNUTAAAAAAAAABQAAAAKAAAAAAAAAAAAAEACgAALWBOWwAAAExJREFUeJzt0DEKwDAMBEHF//+z0tuVOUgwnikFB2KrAAAAvvbMh67qjfGyv834+4HTCRgSMCRgSMCQgCEBQwKGBAwJCAAAAAAA3OAF2VsCFtJwpOEAAAAaZmNUTAAAAAEAAAAdAAAACwAAAAQAAAAKAAEABQEBJGHmWQAAACZmZEFUAAAAAnicY2SgFvjP8J9YpUxUs5QEMGrpqKWjlo5aihUAAKtjAhQeKEvGAAAAGmZjVEwAAAADAAAACwAAAAsAAAAoAAAACgADABQCAYfm0V0AAAAcZmRBVAAAAAR4nGNkYPj/n4FIwESswlHFg1QxAOqKAhTP/5IuAAAAGmZjVEwAAAAFAAAALwAAAAsAAAAWAAAACgABAAQAAPwLGs8AAAAxZmRBVAAAAAZ4nGNkGGTg/3+G/8SqZaKlQ2gNRh0/UGDU8QMFRh0/UGDU8QMFhrTjAfIYAxPCpdbiAAAAAElFTkSuQmCC", "base64");
const fallback = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAYAAABpYH0BAAAACGFjVEwAAAADAAAAAM7tusAAAABMSURBVHic7dAxCsAwDARBxf//s9LblTlIMJ4pBQdiqwAAAL72zIeu6o3xsr/N+PuB0wkYEjAkYEjAkIAhAUMChgQMCQgAAAAAANzgBdlbAhbScKThAAAAGmZjVEwAAAAAAAAAUAAAACgAAAAAAAAAAAABAAoBAUN8T4wAAABOZmRBVAAAAAF4nO3QgQkAIRADwfP771lreMIp4kwBIWwVAADAbqNtedb88aLvR7Pv9IHbCRgSMCRgSMCQgCEBQwKGBAwJCAAAAAAAvGABSFsCFtZpp2gAAAAaZmNUTAAAAAIAAAALAAAACwAAACgAAAAKAAEABQIBe7GhrgAAABxmZEFUAAAAA3icY2Rg+P+fgUjARKzCUcWDVDEA6ooCFAGvboYAAAAaZmNUTAAAAAQAAAAvAAAACwAAABYAAAAKAAMAFAAAAZ4ACwAAADFmZEFUAAAABXicY2QYZOD/f4b/xKploqVDaA1GHT9QYNTxAwVGHT9QYNTxAwWGtOMB8hgDE0L/elcAAAAASUVORK5CYII=", "base64");
const gif = Buffer.from("R0lGODlhUAAoAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAAUAAoAAAIewABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkxgDqFzJMgDKji1jvuQYs+XMjTVZ3tSYc+XOjD1V/kwZdOjFoC6NVkSqdGnRphOZQp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTqhUZEAAh+QQJFAAAACwEAAoAHQALAIEAAAAA/wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgAh+QQNDwAAACwoAAoACwALAIEAAAAAAP8AAAAAAAAIFQADCBxIsKDBgwgTKlzIsKHDhwECAgAh+QQFGQAAACwoAAoAHQALAIEAAAD//wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgA7", "base64");
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("APNG parses fractional frame delays and rejects unsupported or truncated frame data", () => {
  expect(apngTimeline(apng)).toEqual({ width: 80, height: 40, ends: [100_000, 300_000, 450_000, 700_000], fileBytes: apng.length });
  expect(() => apngTimeline(fallback)).toThrow("default image must be");
  expect(() => apngTimeline(apng.subarray(0, -1))).toThrow("malformed");
  const invalid = Buffer.from(apng);
  invalid.writeUInt32BE(2049, 16);
  expect(() => apngTimeline(invalid)).toThrow("dimensions");
  const control = apng.indexOf("fcTL") + 4;
  const fractional = Buffer.from(apng);
  fractional.writeUInt16BE(1, control + 20);
  fractional.writeUInt16BE(60, control + 22);
  expect(apngTimeline(fractional).ends[0]).toBe(16_000);
  fractional.writeUInt16BE(0, control + 22);
  expect(apngTimeline(fractional).ends[0]).toBe(10_000);
  fractional.writeUInt16BE(0, control + 20);
  expect(() => apngTimeline(fractional)).toThrow("positive delay");
  fractional.writeUInt32BE(99, control);
  expect(() => apngTimeline(fractional)).toThrow("chunk sequence");
});

test("AnimatedImage uses nearest-start timing and clears strictly after the duration", () => {
  const ends = apngTimeline(apng).ends;
  const frames = [0, 4, 5, 19, 20, 37, 38, 69, 70, 71, 75, 139, 140, 149];
  const pick = (mode: "loop" | "pause-after-finish" | "clear-after-finish") =>
    frames.map(frame => animatedFrameIndex(ends, frame, 100, 1, mode));
  expect(pick("loop")).toEqual([0,0,1,1,2,2,3,3,0,0,1,3,0,1]);
  expect(pick("pause-after-finish")).toEqual([0,0,1,1,2,2,3,3,3,3,3,3,3,3]);
  expect(pick("clear-after-finish")).toEqual([0,0,1,1,2,2,3,3,3,null,null,null,null,null]);
  expect(animatedFrameIndex(ends, 35, 100, 2, "loop")).toBe(0);
  expect(animatedFrameIndex(ends, 35, 100, 2, "clear-after-finish")).toBe(3);
  expect(animatedFrameIndex(ends, 36, 100, 2, "clear-after-finish")).toBeNull();
  expect(animatedFrameIndex(ends, 3, 8, 1, "loop")).toBe(3);
});

const fixture = `
import { AbsoluteFill, AnimatedImage, Composition, registerRoot, staticFile } from "remotion";
import png from "./overlay.apng";
const choices = ["loop", "pause-after-finish", "clear-after-finish", "loop", "pause-after-finish", "clear-after-finish"];
function Scene() {
  return <AbsoluteFill style={{backgroundColor:"#778899"}}>{choices.map((loopBehavior,i)=>
    <div key={i} style={{position:"absolute",left:i%3*80,top:Math.floor(i/3)*40}}>
      <AnimatedImage src={i<3?png:staticFile("透明.gif")} width={80} height={40} loopBehavior={loopBehavior}/>
    </div>
  )}</AbsoluteFill>;
}
function Trim() {
  return <AbsoluteFill style={{backgroundColor:"#778899"}}>
    <AnimatedImage src={png} width={80} height={40} from={3} trimBefore={4} durationInFrames={9} playbackRate={2}/>
  </AbsoluteFill>;
}
registerRoot(()=><>
  <Composition id="Animated" component={Scene} width={240} height={80} durationInFrames={143} fps={100}/>
  <Composition id="Trim" component={Trim} width={80} height={40} durationInFrames={15} fps={100}/>
</>);`;

test.skipIf(!process.env.RENDRIX_ENGINE)("native GIF and APNG match transparent frames, clear, loop and reverse preview seeks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-animated-image-"));
  try {
    const assets = join(dir, "public"), entry = join(dir, "entry.jsx");
    await mkdir(assets);
    await Promise.all([writeFile(entry, fixture), writeFile(join(dir, "overlay.apng"), apng),
      writeFile(join(assets, "透明.gif"), gif)]);
    expect((await checkCompatibility(entry)).issues).toEqual([]);
    const run = (id: string, length: number) => {
      const out = join(dir, id + ".mp4"), raw = join(dir, id + ".rgba");
      const p = Bun.spawnSync([process.execPath, cli, "render", entry, id, out, "--remotion-entry", "--renderer", "cpu",
        "--public-dir", assets, "--frames", `0-${length - 1}`, "--raw-frames", raw, "--muted"], { stdout: "pipe", stderr: "pipe" });
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      expect(JSON.parse(p.stdout.toString()).probe.streams[0]).toMatchObject({ nb_read_frames: String(length) });
      return readFile(raw);
    };
    const raw = await run("Animated", 72);
    const trim = await run("Trim", 15);
    expect(raw.length).toBe(240 * 80 * 4 * 72);
    expect(trim.length).toBe(80 * 40 * 4 * 15);
    const state = (pixels: Buffer, frame: number, box: number, w: number, h: number) => [9,27,45,63].map((left, i) => {
      const x = left + (box % 3) * 80, y = 15 + Math.floor(box / 3) * 40;
      const at = ((frame * h + y) * w + x) * 4;
      const rgb = [...pixels.subarray(at, at + 4)];
      if (rgb[0] === 119 && rgb[1] === 136 && rgb[2] === 153 && rgb[3] === 255) return ".";
      expect(rgb).toEqual([[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,0,255]][i]!);
      return "RGBY"[i];
    }).join("");
    for (const [frame, colors] of [
      [0,["R...","R...","R..."]], [4,["R...","R...","R..."]], [5,["RG..","RG..","RG.."]],
      [20,["..B.","..B.","..B."]], [38,["...Y","...Y","...Y"]], [70,["R...","...Y","...Y"]], [71,["R...","...Y","...."]],
    ] as const) expect(Array.from({ length: 6 }, (_, i) => state(raw, frame, i, 240, 80))).toEqual([...colors, ...colors]);
    expect([0,2,3,4,7,8,14].map(frame => state(trim, frame, 0, 80, 40)))
      .toEqual(["....","....","R...","RG..","RG..","....","...."]);
    await withPreviewSession({ input: entry, remotionEntry: true, renderer: "cpu", composition: "Animated", publicDir: assets }, async session => {
      const bytes: Buffer[] = [];
      for (const [i,frame] of [70,5,71,5].entries()) {
        const out = join(dir, `seek-${i}.png`);
        await session.seek({ frame, out });
        bytes.push(await readFile(out));
      }
      expect(bytes[1]!.equals(bytes[3]!)).toBe(true);
      expect(bytes[0]!.equals(bytes[2]!)).toBe(false);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
