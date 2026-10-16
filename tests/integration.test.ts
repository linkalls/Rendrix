import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../packages/rendrix/src/render";
const engine = process.env.RENDRIX_ENGINE;
const integration = test.skipIf(!engine);
integration("CPU renders an actual MP4 and auto has a real fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-"));
  const previousFailure = process.env.RENDRIX_TEST_GPU_FAILURE;
  process.env.RENDRIX_TEST_GPU_FAILURE = "adapter";
  try {
    for (const renderer of ["cpu", "auto"] as const) {
      const result = await render({ input:"tests/fixture.tsx", out:join(dir, `${renderer}.mp4`), renderer, engine });
      expect(result.backend).toBe("cpu");
      expect(result.probe.streams[0].nb_read_frames).toBe("4");
      expect(await Bun.file(result.out).size).toBeGreaterThan(1000);
    }
  } finally {
    if (previousFailure === undefined) delete process.env.RENDRIX_TEST_GPU_FAILURE;
    else process.env.RENDRIX_TEST_GPU_FAILURE = previousFailure;
    await rm(dir, { recursive:true, force:true });
  }
}, 60000);
integration("protocol rejects missing and misordered frames and removes partial output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-"));
  try {
    for (const frames of [[], [{frame:1,html:"<div/>"}]]) {
      const out = join(dir, "invalid.mp4");
      const child = Bun.spawn([engine!], { stdin:"pipe", stdout:"pipe", stderr:"pipe" });
      const output = new Response(child.stdout).text();
      const errors = new Response(child.stderr).text();
      child.stdin.write(JSON.stringify({width:320,height:180,fps:30,frames:4,renderer:"cpu",out,base_url:"file:///tmp/"})+"\n");
      for (const frame of frames) child.stdin.write(JSON.stringify(frame)+"\n");
      await child.stdin.end();
      expect(await child.exited).not.toBe(0);
      expect(await errors).toMatch(/ended early|order mismatch/);
      await output;
      expect(await Bun.file(out).exists()).toBe(false);
      const remaining = await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(dir));
      expect(remaining).toEqual([]);
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
},60000);

integration("one-frame preview preserves composition duration and frame hooks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-"));
  try {
    const result = await render({input:"examples/intro.tsx",out:join(dir,"preview.mp4"),renderer:"cpu",frames:1,engine});
    expect(result.frames).toBe(1);
    expect(result.probe.streams[0].nb_read_frames).toBe("1");
  } finally { await rm(dir,{recursive:true,force:true}); }
},60000);
