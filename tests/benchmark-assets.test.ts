import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateAssets } from "../benchmarks/generate-assets";

test.skipIf(!process.env.RENDRIX_ENGINE)("benchmark PNGs decode through an independent decoder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-png-"));
  try {
    await generateAssets(dir);
    for (let i = 0; i < 4; i++) {
      const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", join(dir, `photo-${i}.png`),
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stdout: "pipe", stderr: "pipe" });
      const [pixels, errors] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text()]);
      expect(await child.exited).toBe(0);
      expect(errors).toBe("");
      expect(pixels.byteLength).toBe(512 * 512 * 3);
      expect([...new Uint8Array(pixels).slice(0, 3)]).toEqual([i * 50 % 256, i * 70 % 256, i * 37]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
