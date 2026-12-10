import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { renderFrames, stitchFramesToVideo } from "../packages/rendrix/src/render";
const formats = ["png", "webp"] as const;
type Format = (typeof formats)[number];
const base = { width: 1280, height: 720, fps: 30 };
const input = resolve("examples/intro.tsx");
let expected: string | undefined;
const rows: {format: Format; generate: number; stitch: number; total: number; bytes: number;}[] = [];
async function sample(format: Format, count: number, warmup = false) {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-sequence-bench-"));
  try {
    const out = join(dir, "frames");
    const file = join(dir, "result.mp4");
    const start = performance.now();
    await renderFrames({ input, out, renderer: "cpu", imageFormat: format, frames: count });
    const generated = performance.now();
    const frames = (await readdir(out)).sort().map(name => join(out, name));
    if (frames.length !== count) throw new Error("wrong sequence length " + frames.length);
    const stitchAt = performance.now();
    await stitchFramesToVideo({ ...base, frames, imageFormat: format, outputLocation: file });
    const end = performance.now();
    let bytes = 0;
    for (const frame of frames) bytes += (await stat(frame)).size;
    const ffmpeg = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", file, "-map", "0:v:0",
      "-threads", "1", "-f", "framemd5", "pipe:1"], {stdout:"pipe",stderr:"pipe"});
    if (ffmpeg.exitCode !== 0) throw new Error(ffmpeg.stderr.toString());
    const hashes = ffmpeg.stdout.toString();
    if (hashes.trim().split("\n").filter(line => !line.startsWith("#")).length !== count) throw new Error("wrong decoded frame count");
    if (!warmup) {
      if (expected === undefined) expected = hashes;
      if (hashes !== expected) throw new Error("decoded video frame hash or timestamps differ");
      rows.push({ format, generate: (generated - start) / 1e3, stitch: (end - stitchAt) / 1e3,
        total: (end - start) / 1e3, bytes });
    }
    console.log(JSON.stringify({ warmup, sample: rows.at(-1), format, count }));
  } finally { await rm(dir, {recursive:true, force:true}); }
}
await sample("png",12,true);
await sample("webp",12,true);
for (let i=0;i<3;i++) for (const format of (i % 2 ? [...formats].reverse() : formats)) await sample(format,150);
console.log(JSON.stringify({ rows, framesVerified:150, exactDecodedFrameHashesAndTimestamps:true }));
