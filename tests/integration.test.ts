import { test, expect } from "bun:test";
import { mkdtemp, rm, copyFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { render, resolveEngine } from "../packages/rendrix/src/render";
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

integration("missing FFmpeg/ffprobe reports failure and preserves an existing output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-tools-"));
  const out = join(dir, "existing.mp4");
  const previous = { RENDRIX_FFMPEG: process.env.RENDRIX_FFMPEG, RENDRIX_FFPROBE: process.env.RENDRIX_FFPROBE };
  try {
    await Bun.write(out, "existing output sentinel");
    for (const key of ["RENDRIX_FFMPEG", "RENDRIX_FFPROBE"] as const) {
      process.env[key] = join(dir, "missing executable.exe");
      await expect(render({ input: "tests/fixture.tsx", out, renderer: "cpu", engine })).rejects.toThrow();
      expect(await Bun.file(out).text()).toBe("existing output sentinel");
      expect(await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(dir))).toEqual([]);
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  } finally {
    for (const key of ["RENDRIX_FFMPEG", "RENDRIX_FFPROBE"] as const) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
integration("protocol rejects missing and misordered frames and removes partial output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-"));
  try {
    for (const frames of [[], [{frame:1,html:"<div/>"}]]) {
      const out = join(dir, "invalid.mp4");
      const child = Bun.spawn([await resolveEngine(engine)], { stdin:"pipe", stdout:"pipe", stderr:"pipe" });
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

integration("native abort record is quiet before and after the last frame without publishing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-abort-protocol-"));
  const out = join(dir, "existing.mp4");
  try {
    await Bun.write(out, "original video");
    const binary = await resolveEngine(engine);
    const config = JSON.stringify({ width: 320, height: 180, fps: 30, frames: 1, renderer: "cpu", out,
      base_url: pathToFileURL(process.cwd() + "/").href });
    const frame = JSON.stringify({ frame: 0, html: "<div/>" });
    for (const records of [['{"abort":true}'], [frame, '{"abort":true}']]) {
      const child = Bun.spawnSync([binary], { stdin: Buffer.from([config, ...records, ""].join("\n")) });
      expect(child.exitCode).not.toBe(0);
      expect(child.stderr.toString()).not.toContain("Rendrix failed:");
      expect(child.stdout.toString()).not.toContain('"complete":true');
      expect(await Bun.file(out).text()).toBe("original video");
      expect(await Array.fromAsync(new Bun.Glob("*.partial.*").scan(dir))).toEqual([]);
    }
    const malformed = Bun.spawnSync([binary], { stdin: Buffer.from([config, frame, '{"abort":false}', ""].join("\n")) });
    expect(malformed.exitCode).not.toBe(0);
    expect(malformed.stderr.toString()).toContain("Unexpected data after final frame");
    expect(await Bun.file(out).text()).toBe("original video");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

integration("Unicode file URLs, relative assets and safe replacement of an existing MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-日本語 space-"));
  try {
    // Place the entry under the workspace so Bun can resolve React dependencies.
    const entryDir = join(process.cwd(), "artifacts", `日本語 space-${Date.now()}`);
    await mkdir(entryDir, { recursive: true });
    try {
      const input = join(entryDir, "動画.tsx");
      await copyFile("examples/mark.png", join(entryDir, "画像.png"));
      await copyFile("assets/Roboto.ttf", join(entryDir, "書体.ttf"));
      await Bun.write(input, `export const config={width:320,height:180,fps:30,durationInFrames:4};
        export const fonts=["書体.ttf"];
        export default function Video(){return <div><img src="画像.png" width="48" height="48"/>Unicode path</div>}`);
      const out = join(dir, "動画 output.mp4");
      for (let i = 0; i < 2; i++) {
        const result = await render({ input: pathToFileURL(input).href, out, renderer: "cpu", engine });
        expect(result.backend).toBe("cpu");
        expect(result.encoder).toBe("libx264");
        expect(result.probe.streams[0].nb_read_frames).toBe("4");
      }
      const prior = await Bun.file(out).arrayBuffer();
      await expect(render({ input, out, renderer: "cpu", engine, encoder: "invalid" as never })).rejects.toThrow();
      await expect(render({ input, out, renderer: "cpu", engine, fonts: [join(dir, "missing font.ttf")] })).rejects.toThrow();
      const invalidFont = join(dir, "invalid.ttf");
      await Bun.write(invalidFont, "not a font");
      await expect(render({ input, out, renderer: "cpu", engine, fonts: [invalidFont] })).rejects.toThrow();
      expect(await Bun.file(out).arrayBuffer()).toEqual(prior);
      expect(await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(dir))).toEqual([]);
    } finally { await rm(entryDir, { recursive: true, force: true }); }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);

integration("React frame failure lets Rust reap FFmpeg and remove temporary output", async () => {
  const dir = join(process.cwd(), "artifacts", `failure-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  try {
    const input = join(dir, "failure.tsx");
    const out = join(dir, "failed.mp4");
    await Bun.write(input, `export const config={width:320,height:180,fps:30,durationInFrames:4};
      export default function Video(){throw new Error("deliberate React failure")}`);
    await expect(render({ input, out, renderer: "cpu", engine })).rejects.toThrow("deliberate React failure");
    expect(await Bun.file(out).exists()).toBe(false);
    const child = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", input,
      "--out", out, "--engine", (await resolveEngine(engine)), "--renderer", "cpu"]);
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain("deliberate React failure");
    expect(child.stderr.toString()).not.toContain("unknown field");
    expect(await Bun.file(out).exists()).toBe(false);
    expect(await Array.fromAsync(new Bun.Glob("*.partial.mp4").scan(dir))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);

integration("one-frame preview preserves composition duration and frame hooks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-preview-"));
  try {
    const result = await render({input:"examples/intro.tsx",out:join(dir,"preview.mp4"),renderer:"cpu",frames:1,engine});
    expect(result.frames).toBe(1);
    expect(result.probe.streams[0].nb_read_frames).toBe("1");
  } finally { await rm(dir,{recursive:true,force:true}); }
},60000);
