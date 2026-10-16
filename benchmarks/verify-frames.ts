// Decode both exports and compare each frame's PTS, dimensions, size and MD5.
export {};
const [left, right] = Bun.argv.slice(2);
if (!left || !right) throw new Error("Usage: bun benchmarks/verify-frames.ts LEFT.mp4 RIGHT.mp4");
async function frames(path: string) {
  const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", path,
    "-map", "0:v:0", "-f", "framemd5", "-"], { stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  if (await child.exited !== 0) throw new Error(`Cannot decode ${path}`);
  return output.split(/\r?\n/).filter(line => line.trim() && !line.startsWith("#"));
}
const a = await frames(left);
const b = await frames(right);
const changed = a.flatMap((frame, index) => frame === b[index] ? [] : [index]);
console.log(JSON.stringify({ left, right, left_frames: a.length, right_frames: b.length,
  identical: a.length === b.length && changed.length === 0, changed_frames: changed }));
if (a.length !== b.length || changed.length) process.exitCode = 1;
