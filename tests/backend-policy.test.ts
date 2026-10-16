import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveEngine } from "../packages/rendrix/src/render";

test.skipIf(!process.env.RENDRIX_GPU_ENGINE)("GPU-feature binary: forced CPU isolation and initialization fallback", async () => {
  const engine = await resolveEngine(process.env.RENDRIX_GPU_ENGINE);
  const dir = await mkdtemp(join(tmpdir(), "rendrix-policy-"));
  try {
    const stages = process.env.RENDRIX_HARDWARE_GPU === "1" ? ["adapter", "device", "renderer"] : ["adapter"];
    for (const stage of stages) for (const mode of ["cpu", "auto", "gpu", "hybrid"]) {
      const out = join(dir, `${stage}-${mode}.mp4`);
      const child = Bun.spawn([engine], { stdin: "pipe", stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_TEST_GPU_FAILURE: stage, RENDRIX_ALLOW_SOFTWARE_GPU: "0" } });
      const output = new Response(child.stdout).text();
      const errors = new Response(child.stderr).text();
      child.stdin.write(JSON.stringify({ width: 320, height: 180, fps: 30, frames: 1,
        renderer: mode, out, base_url: "file:///" }) + "\n");
      child.stdin.write(JSON.stringify({ frame: 0, html: "<div>CPU isolation</div>" }) + "\n");
      await child.stdin.end();
      const status = await child.exited;
      const log = await errors;
      const messages = (await output).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      if (mode === "cpu" || mode === "auto") {
        expect(status).toBe(0);
        expect(messages.at(-1).backend).toBe("cpu");
        expect(messages.at(-1).complete).toBe(true);
        if (mode === "cpu") expect(log).not.toMatch(/GPU adapter:|falling back/);
        else expect(log).toContain(`Simulated GPU ${stage} failure`);
      } else {
        expect(status).not.toBe(0);
        expect(log).toContain(`Simulated GPU ${stage} failure`);
        expect(await Bun.file(out).exists()).toBe(false);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 180000);

test.skipIf(!process.env.RENDRIX_GPU_ENGINE || process.env.RENDRIX_HARDWARE_GPU !== "1")(
  "runtime GPU failure aborts auto without publishing or switching renderer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-runtime-"));
    try {
      const out = join(dir, "existing.mp4");
      await Bun.write(out, "keep previous output");
      const child = Bun.spawn([await resolveEngine(process.env.RENDRIX_GPU_ENGINE)], {
        stdin: "pipe", stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_TEST_GPU_FAILURE: "", RENDRIX_ALLOW_SOFTWARE_GPU: "0", RENDRIX_TEST_GPU_FRAME_FAILURE: "1" },
      });
      const output = new Response(child.stdout).text();
      const errors = new Response(child.stderr).text();
      child.stdin.write(JSON.stringify({ width: 320, height: 180, fps: 30, frames: 1,
        renderer: "auto", out, base_url: "file:///" }) + "\n");
      child.stdin.write(JSON.stringify({ frame: 0, html: "<div>Runtime failure</div>" }) + "\n");
      await child.stdin.end();
      expect(await child.exited).not.toBe(0);
      const log = await errors;
      expect(log).toContain("Simulated GPU frame failure after initialization");
      expect(log).not.toContain("falling back");
      expect(JSON.parse((await output).trim()).backend).toBe("gpu");
      expect(await Bun.file(out).text()).toBe("keep previous output");
      expect(await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(dir))).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60000,
);
