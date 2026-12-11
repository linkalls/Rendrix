import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectAvif, verifyAvifStreams } from "../packages/rendrix/src/remotion-avif";
import { probeLocalImageDimensions } from "../packages/rendrix/src/remotion-image-metadata";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { withPreviewSession } from "../packages/rendrix/src/render";

// Original 80×40 libavif fixtures: four colored blocks with unequal delays,
// the color track's still item, and (for RGBA) a linked full-range alpha track.
const rgba = Buffer.from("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", "base64");
const rgb = Buffer.from("AAAALGZ0eXBhdmlzAAAAAGF2aWZhdmlzbXNmMWlzbzhtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAQFAAAANAAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAUAAAACgAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAC5m1vb3YAAAB4bXZoZAEAAAAAAAAA5z6B/AAAAADnPoH8AAAD6P//////////AAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAJmdHJhawAAAGh0a2hkAQAAAQAAAADnPoH8AAAAAOc+gfwAAAABAAAAAP//////////AAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAABQAAAAKAAAAAAALGVkdHMAAAAkZWxzdAEAAAEAAAABAAAAAAAAArwAAAAAAAAAAAABAAAAAAHKbWRpYQAAACxtZGhkAQAAAAAAAADnPoH8AAAAAOc+gfwAAAPoAAAAAAAAArxVxAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAABdW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATVzdGJsAAAAlXN0c2QAAAAAAAAAAQAAAIVhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAFAAKABIAAAASAAAAAAAAAABCkFPTSBDb2RpbmcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABBjY3N0AAAAAHwAAAAAAAAwc3R0cwAAAAAAAAAEAAAAAQAAAGQAAAABAAAAyAAAAAEAAACWAAAAAQAAAPoAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAQAAAABAAAAJHN0c3oAAAAAAAAAAAAAAAQAAAA0AAAAlwAAACoAAAATAAAAFHN0Y28AAAAAAAAAAQAABAUAAAAUc3RzcwAAAAAAAAABAAAAAQAAARBtZGF0EgAKDQAAAAMs+c2vkQENBoQyIRQAIAAAvT5zih8xXrGo67z339oCuALgCWrIa3Iw7E9PJBIAMk8hAfAgAAARoAAgANxh5auBDqoZ8/LiMlqcGICiKJO5d6h8PBiitmYpG8jQ3kXBC80jqrGzFCaO/QG/GWHVMms/82aoZTrARKXZzb99g8ZjMkIyAeCAACAjQABAAAIHPiWMgFcSa8knO3hK/tr4ONxuhKYZLVK1EZ1C/pX2aPhzM7EywSjy/wNR1fMUuOwWMEo45nASADImMgIBBAAAvQABAAUZEV7817CgK6lbLBK/0X5A+uT70GuqMQ8EVKASADIPMgMABoAAo0AAQACjC1sM", "base64");
const still = Buffer.from("AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAGGbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAHPAAAATAACAAAAAQAAAa4AAAAhAAAAQmlpbmYAAAAAAAIAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAABppbmZlAgAAAAACAABhdjAxQWxwaGEAAAAAGmlyZWYAAAAAAAAADmF1eGwAAgABAAEAAADDaXBycAAAAJ1pcGNvAAAAFGlzcGUAAAAAAAAAUAAAACgAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAAA5waXhpAAAAAAEIAAAADGF2MUOBABwAAAAAOGF1eEMAAAAAdXJuOm1wZWc6bXBlZ0I6Y2ljcDpzeXN0ZW1zOmF1eGlsaWFyeTphbHBoYQAAAAAeaXBtYQAAAAAAAAACAAEEAQKDBAACBAEFhgcAAAB1bWRhdBIACgYYGWfOwqAyFUQAANzAXfZ4kiJeq1iinWZ9mMxdRBIACgkYGWfOwQENBoQyPUQAANtHmBuaSsZYtb83pZmOiogsh0w15NxogJEefGRvumSD+trrvBftu5ZBB0lFIKVYVtHQQXMaWk+pDCc=", "base64");
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const budget = 4 * 80 * 40 * 4;
const color = { id: 1, width: 80, height: 40, ends: [100_000, 300_000, 450_000, 700_000] };

test("AVIF picture and alpha tracks are structurally linked and bounded before decoding", () => {
  expect(inspectAvif(rgb, budget)).toEqual({ color });
  expect(inspectAvif(rgba, budget)).toEqual({ color, alpha: { ...color, id: 2, alphaOf: 1 } });
  expect(() => inspectAvif(rgba, budget - 1)).toThrow("decoded-pixel budget");
  expect(() => inspectAvif(still, budget)).toThrow("AVIF animation");
  expect(() => inspectAvif(rgba.subarray(0, -1), budget)).toThrow("container box");
  const unrelated = Buffer.from(rgba);
  unrelated.writeUInt32BE(7, unrelated.lastIndexOf("auxl") + 4);
  expect(() => inspectAvif(unrelated, budget)).toThrow("matching source clocks");
  const edits = Buffer.from(rgba);
  edits.writeBigUInt64BE(699n, edits.indexOf("elst") + 12);
  expect(() => inspectAvif(edits, budget)).toThrow("edited animation");
  const external = Buffer.from(rgba);
  external[external.indexOf("url ") + 7] = 0;
  expect(() => inspectAvif(external, budget)).toThrow("external media data");
  const transform = Buffer.from(rgba);
  transform.writeUInt32BE(0, transform.indexOf("tkhd") + 4 + 52);
  expect(() => inspectAvif(transform, budget)).toThrow("transformed picture");
});

test("AVIF stream selection ignores still thumbnails and rejects a wrong alpha clock", () => {
  const base = { codec_name: "av1", codec_tag_string: "av01", width: 80, height: 40, color_range: "pc",
    time_base: "1/1000", nb_frames: "4" };
  const picture = { ...base, id: "0x1", index: 2, pix_fmt: "yuv420p", color_space: "smpte170m", color_transfer: "iec61966-2-1" };
  const alpha = { ...base, id: "0x2", index: 3, pix_fmt: "gray" };
  const streams = [{ ...picture, index: 0, nb_frames: "1" }, { ...alpha, index: 1, nb_frames: "1" }, picture, alpha];
  const make = (index: number) => [0, 100, 300, 450].map((pts, i) =>
    ({ stream_index: index, pts, duration: [100, 200, 150, 250][i]! }));
  const packets = [...make(3), ...make(2)];
  const layout = inspectAvif(rgba, budget);
  expect(verifyAvifStreams(layout, { streams, packets })).toEqual({ color: 2, alpha: 3 });
  expect(() => verifyAvifStreams(layout, { streams, packets: [{ ...packets[0]!, duration: 99 }, ...packets.slice(1)] }))
    .toThrow("packet timeline");
  expect(() => verifyAvifStreams(layout, { streams: [...streams.slice(0, -1), { ...alpha, pix_fmt: "yuv420p" }], packets }))
    .toThrow("alpha stream");
  expect(() => verifyAvifStreams(layout, { streams: [{ ...streams[0]!, nb_frames: "4" }, ...streams.slice(1)], packets }))
    .toThrow("picture stream");
});

test("animated AVIF dimensions use the picture canvas, without FFprobe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-avif-dimensions-"));
  const path = join(dir, "動画 #1.bin");
  const oldProbe = process.env.RENDRIX_FFPROBE;
  process.env.RENDRIX_FFPROBE = join(dir, "unavailable-ffprobe");
  try {
    const thumbnail = Buffer.from(rgba);
    thumbnail.writeUInt32BE(10, thumbnail.indexOf("ispe") + 8);
    const laterBrand = Buffer.from(rgb);
    // Only make the true animation brand visible past the initial 33 bytes.
    laterBrand.write("mif1", 8);
    laterBrand.write("mif1", 16);
    laterBrand.write("mif1", 20);
    laterBrand.write("avis", 40);
    for (const asset of [rgb, rgba, thumbnail, laterBrand]) {
      await writeFile(path, asset);
      expect(await probeLocalImageDimensions(path, dir)).toEqual({ width: 80, height: 40 });
    }
    await writeFile(path, still);
    await expect(probeLocalImageDimensions(path, dir)).rejects.toThrow("requires a non-fragmented AVIF animation");
    await writeFile(path, rgba.subarray(0, -1));
    await expect(probeLocalImageDimensions(path, dir)).rejects.toThrow("container box");
    const ordinaryContainer = Buffer.from("00000014667479706d7034320000000069736f6d", "hex");
    await writeFile(path, ordinaryContainer);
    await expect(probeLocalImageDimensions(path, dir)).rejects.toThrow("supports local");
    await writeFile(path, rgb);
    await truncate(path, 16 * 1024 * 1024 + 1);
    await expect(probeLocalImageDimensions(path, dir)).rejects.toThrow("AVIF metadata input exceeds 16 MiB");
  } finally {
    if (oldProbe === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = oldProbe;
    await rm(dir, { recursive: true, force: true });
  }
});

const fixture = `
import { AbsoluteFill, AnimatedImage, Composition, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
import alpha from "./透明 #1.avif";
const file = staticFile("カラーパネル.avif");
function Display() {
 return <AbsoluteFill style={{backgroundColor:"#778899"}}>
  {["loop","pause-after-finish","clear-after-finish"].map((loopBehavior,i)=>
   <div key={i} style={{position:"absolute",top:0,left:80*i}}>
    <AnimatedImage src={alpha} width={80} height={40} loopBehavior={loopBehavior}/>
   </div>)}
  <div style={{position:"absolute",top:0,left:240}}><AnimatedImage src={file} width={80} height={40}/></div>
 </AbsoluteFill>;
}
registerRoot(()=><>
  <Composition id="Avif" component={Display} width={320} height={40} fps={100} durationInFrames={143}/>
  <Composition id="Alpha" component={()=><AnimatedImage src={alpha} width={80} height={40}/>}
    width={10} height={10} fps={100} durationInFrames={75}
    calculateMetadata={() => getImageDimensions(alpha)}/>
</>);
`;

test.skipIf(!process.env.RENDRIX_ENGINE)("native AVIF render follows both animation tracks and preserves alpha", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-avif-render-"));
  try {
    const input = join(dir, "entry.jsx"), publicDir = join(dir, "public");
    await mkdir(publicDir);
    await Promise.all([writeFile(input, fixture), writeFile(join(dir, "透明 #1.avif"), rgba),
      writeFile(join(publicDir, "カラーパネル.avif"), rgb)]);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const raw = join(dir, "frames.rgba"), out = join(dir, "video.mp4");
    const common = ["--remotion-entry", "--public-dir", publicDir, "--renderer", "cpu"];
    const run = (...args: string[]) => {
      const p = Bun.spawnSync([process.execPath, cli, ...args, ...common], { stdout: "pipe", stderr: "pipe" });
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      return JSON.parse(p.stdout.toString());
    };
    expect(run("render",input,"Avif",out,"--frames","0-71","--raw-frames",raw,"--muted").probe.streams[0])
      .toMatchObject({ nb_read_frames: "72" });
    const pixels = await readFile(raw);
    expect(pixels.length).toBe(320*40*4*72);
    const classify = (frame: number, panel: number) => [9,27,45,63].map((x, i) => {
      const at = ((frame*40+15)*320+panel*80+x)*4;
      const r = pixels[at]!, g = pixels[at+1]!, b = pixels[at+2]!;
      const matte = panel === 3 ? [120,130,140] : [119,136,153];
      if ([r,g,b].every((v,j)=>Math.abs(v-matte[j]!)<=3)) return ".";
      if (i===0) expect(r-Math.max(g,b)).toBeGreaterThan(90);
      if (i===1) expect(g-Math.max(r,b)).toBeGreaterThan(90);
      if (i===2) expect(b-Math.max(r,g)).toBeGreaterThan(90);
      if (i===3) expect(Math.min(r,g)-b).toBeGreaterThan(90);
      expect(pixels[at+3]).toBe(255);
      return "RGBY"[i];
    }).join("");
    for (const [f, state] of [
      [0,["R...","R...","R...","R..."]], [4,["R...","R...","R...","R..."]],
      [5,[".G..",".G..",".G..",".G.."]], [20,["..B.","..B.","..B.","..B."]],
      [38,["...Y","...Y","...Y","...Y"]], [70,["R...","...Y","...Y","R..."]],
      [71,["R...","...Y","....","R..."]],
    ] as const) expect([0,1,2,3].map(i=>classify(f,i))).toEqual([...state]);
    const png = join(dir,"alpha.png");
    expect(run("still",input,"Alpha",png,"--frame","0","--transparent")).toMatchObject({ frame: 0, width: 80, height: 40 });
    const decode = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg","-v","error","-i",png,
      "-f","rawvideo","-pix_fmt","rgba","-threads","1","pipe:1"], { stdout: "pipe", stderr: "pipe" });
    if (!decode.success) throw new Error(decode.stderr.toString());
    expect(decode.stdout[3]).toBe(0);
    expect(decode.stdout[(15*80+9)*4+3]).toBe(160);
    await withPreviewSession({ input, remotionEntry:true, renderer:"cpu", publicDir, composition:"Avif" }, async preview => {
      const bytes: Buffer[] = [];
      for (const [i,f] of [71,5,70,5].entries()) {
        const one = join(dir,`seek-${i}.png`);
        await preview.seek({frame:f,out:one});
        bytes.push(await readFile(one));
      }
      expect(bytes[1]!.equals(bytes[3]!)).toBe(true);
      expect(bytes[2]!.equals(bytes[0]!)).toBe(false);
    });
  } finally { await rm(dir, { recursive:true, force:true }); }
}, 45_000);
