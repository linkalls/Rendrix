import {expect, test} from "bun:test";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {checkCompatibility} from "../packages/rendrix/src/check-compatibility";

const fixture = fileURLToPath(new URL("./fixtures/remotion-transition-progress/index.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("migration checker accepts the scoped transition progress hook", async () => {
  expect(await checkCompatibility(fixture)).toEqual({scannedFiles: 1, issues: []});
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native transition progress follows scene timing, not overlays", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-progress-"));
  const blank = [0, 0, 0], fallback = [100, 0, 110];
  const first = [[0, 25, 220], [50, 25, 220], [100, 25, 220], [100, 25, 220], [100, 50, 220]];
  const second = [[25, 0, 220], [50, 0, 220], [75, 0, 220], [75, 0, 220], [75, 0, 220], [75, 50, 220]];
  try {
    for (const id of ["Bookends", "Overlaid"]) {
      const raw = join(dir, id + ".rgba"), video = join(dir, id + ".mp4");
      const job = Bun.spawn([process.execPath, cli, "render", fixture, "--remotion-entry", "--renderer", "cpu",
        "--composition", id, "--out", video, "--raw-frames", raw], {stdout: "ignore", stderr: "pipe"});
      const [error, exit] = await Promise.all([new Response(job.stderr).text(), job.exited]);
      if (exit !== 0) throw Error(error);
      const bytes = await readFile(raw);
      const bookends = id === "Bookends", frames = bookends ? 9 : 6;
      expect(bytes.length).toBe(64 * 32 * 4 * frames);
      expect((await readFile(video)).subarray(4, 8).toString()).toBe("ftyp");
      for (let f = 0; f < frames; f++) {
        const colors = bookends
          ? [first[f] ?? blank, second[f - 3] ?? blank, blank, fallback]
          : [f < 3 ? fallback : blank, f >= 3 ? fallback : blank, f === 2 || f === 3 ? fallback : blank, fallback];
        for (let i = 0; i < colors.length; i++) {
          const offset = ((f * 32 + i * 8 + 2) * 64 + 4) * 4;
          expect([...bytes.subarray(offset, offset + 4)]).toEqual([...colors[i]!, 255]);
        }
      }
    }
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);
