import { cpus } from "node:os";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { makePreviewReplyReader } from "../packages/rendrix/src/preview-reply-reader";

const engine = resolve(process.env.RENDRIX_ENGINE ?? "target/release/rendrix-engine");
const width = 1920, height = 1080, fps = 30, warmups = 3, samples = 12;
const html = `<!doctype html><html><body style="margin:0;background:#1a2741;color:white">
  <div style="padding:80px;font-family:Roboto;font-size:82px;font-weight:bold">Render review</div>
  <div style="margin:0 80px;background:#527de8;width:1540px;height:12px"></div>
  <div style="margin:80px;font-family:Roboto;font-size:52px">A static title and chapter card</div>
  </body></html>`;

async function start(cache: boolean) {
  const child = Bun.spawn([engine, "preview"], {
    stdin: "pipe", stdout: "pipe", stderr: "inherit",
    env: { ...process.env, RENDRIX_STATIC_CACHE: cache ? "1" : "0" },
  });
  const reader = makePreviewReplyReader(child.stdout);
  let next = 0;
  const send = async (value: unknown) => {
    child.stdin.write(JSON.stringify(value) + "\n");
    await child.stdin.flush();
  };
  try {
    await send({ width, height, fps, duration_in_frames: warmups + samples, renderer: "cpu", binary_images: true,
      base_url: pathToFileURL(process.cwd() + sep).href });
    const ready = await reader.read();
    if (ready.backend !== "cpu" || ready.binary_images !== true || ready.width !== width || ready.height !== height) {
      throw new Error("Expected native CPU binary preview");
    }
  } catch (error) {
    child.kill();
    await reader.dispose();
    await child.exited;
    throw error;
  }
  return {
    async measure(frame: number) {
      const before = performance.now(), id = ++next;
      await send({ id, frame, html, out: null });
      const reply = await reader.read();
      if (reply.complete !== true || reply.id !== id || reply.frame !== frame || reply.format !== "png") {
        throw new Error("Unexpected preview reply: " + JSON.stringify(reply));
      }
      if ((reply.static_reused === true) !== (cache && next > 1)) {
        throw new Error("Static cache did not take the expected path");
      }
      const png = await reader.readBytes(reply.byte_length as number);
      return { milliseconds: performance.now() - before, png };
    },
    async close() {
      try {
        await child.stdin.end();
        const end = await reader.read();
        if (end.closed !== true || await child.exited !== 0) throw new Error("Preview did not close cleanly");
      } finally {
        if (child.exitCode === null) child.kill();
        await reader.dispose();
        await child.exited;
      }
    },
  };
}
const median = (values: number[]) => {
  const sorted = values.toSorted((a,b) => a-b);
  return (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2;
};
const sessions: Awaited<ReturnType<typeof start>>[] = [];
try {
  sessions.push(await start(false));
  sessions.push(await start(true));
  const off: number[] = [], on: number[] = [];
  let size = 0;
  for (let frame = 0; frame < warmups + samples; frame++) {
    const first = frame % 2, second = 1 - first;
    const x = await sessions[first]!.measure(frame), y = await sessions[second]!.measure(frame);
    if (!x.png.equals(y.png)) throw new Error("Cache changed PNG bytes");
    size = x.png.length;
    if (frame < warmups) continue;
    off.push((first === 0 ? x : y).milliseconds);
    on.push((first === 1 ? x : y).milliseconds);
  }
  console.log(JSON.stringify({ cpu: cpus()[0]?.model, bun: Bun.version, width, height, fps, warmups, samples,
    png_bytes: size, all_png_bytes_match: true,
    median_off_ms: median(off), median_on_ms: median(on), speedup: median(off) / median(on),
    samples_off_ms: off, samples_on_ms: on }, null, 2));
} finally {
  await Promise.all(sessions.map(session => session.close()));
}
