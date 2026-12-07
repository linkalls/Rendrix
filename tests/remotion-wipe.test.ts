import {expect, test} from "bun:test";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/remotion-wipe/diagonal.jsx", import.meta.url));

test.skipIf(!process.env.RENDRIX_ENGINE)("diagonal wipes reveal and remove complementary corners on native renders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-diagonal-wipe-"));
  try {
    for (const vertical of ["top", "bottom"]) for (const horizontal of ["left", "right"]) {
      for (const transparentIncoming of [false, true]) {
        const tag = vertical + "-" + horizontal + "-" + transparentIncoming;
        const raw = join(dir, tag + ".rgba"), mp4 = join(dir, tag + ".mp4");
        const job = Bun.spawn([process.execPath, cli, "render", fixture, "--remotion-entry", "--renderer", "cpu",
          "--out", mp4, "--raw-frames", raw, "--props", JSON.stringify({direction: "from-" + vertical + "-" + horizontal, transparentIncoming})],
          {stdout:"ignore", stderr:"pipe"});
        const [stderr, exit] = await Promise.all([new Response(job.stderr).text(), job.exited]);
        if (exit !== 0) throw new Error(stderr);
        const rgba = await readFile(raw);
        expect(rgba.length).toBe(40 * 24 * 4 * 8);
        const red = [255,0,0], seen = transparentIncoming ? [0,0,0] : [0,0,255];
        for (const frame of [2,3,4,5,6]) {
          const distance = (frame - 2) / 2;
          for (const x of [2,8,15,23,31,37]) for (const y of [2,6,11,17,21]) {
            const u = (x + .5) / 40, v = (y + .5) / 24;
            const diagonal = (horizontal === "left" ? u : 1 - u) + (vertical === "top" ? v : 1 - v);
            if (Math.abs(diagonal - distance) < .065) continue; // edge antialiasing differs across renderers
            const at = ((frame * 24 + y) * 40 + x) * 4;
            expect([...rgba.subarray(at, at + 3)]).toEqual(diagonal < distance ? seen : red);
          }
        }
      }
    }
  } finally { await rm(dir, {recursive:true,force:true}); }
}, 45000);
