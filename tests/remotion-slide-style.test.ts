import {expect, test} from "bun:test";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const fixture = fileURLToPath(new URL("./fixtures/remotion-slide/styles.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const yellow = [255, 255, 0, 255], green = [0, 255, 0, 255], red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
const magenta = [255, 0, 255, 255], cyan = [0, 255, 255, 255];

test.skipIf(!process.env.RENDRIX_ENGINE)("slide styles persist outside overlap, compose on a middle scene and can override transform", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-slide-style-"));
  try {
    for (const id of ["SlideStyles", "SlideOverride", "Middle"]) {
      const raw = join(dir, id + ".rgba");
      const video = join(dir, id + ".mp4");
      const job = Bun.spawn([process.execPath, cli, "render", fixture, "--remotion-entry", "--renderer", "cpu",
        "--composition", id, "--out", video, "--raw-frames", raw], {stdout: "ignore", stderr: "pipe"});
      const [error, exit] = await Promise.all([new Response(job.stderr).text(), job.exited]);
      if (exit !== 0) throw Error(error);
      const bytes = await readFile(raw);
      const middle = id === "Middle", frames = middle ? 10 : 8;
      expect(bytes.length).toBe(64 * 32 * 4 * frames);
      expect((await readFile(video)).subarray(4, 8).toString()).toBe("ftyp");
      for (let f = 0; f < frames; f++) for (let x = 0; x < 64; x++) for (let y = 0; y < 32; y++) {
        const incoming = id === "SlideOverride" ? f >= 2 : f >= 6 || (f >= 2 && x >= 64 - 16 * (f - 2));
        const expected = middle
          ? f < 2 ? yellow : f === 2 || (f === 3 && x < 32) ? magenta : f >= 8 || (f === 7 && x >= 32) ? cyan : green
          : y < 8 ? incoming ? green : yellow : incoming ? blue : red;
        const i = (f * 64 * 32 + y * 64 + x) * 4;
        if (expected.some((value, c) => bytes[i + c] !== value)) {
          throw new Error(`${id} frame ${f} pixel ${x},${y}: ${[...bytes.subarray(i, i + 4)]}, expected ${expected}`);
        }
      }
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);
