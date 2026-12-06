import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderFrames } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./composition-fixture.tsx", import.meta.url));

test.skipIf(!engine)("native PNG sequence CLI preserves composition frame numbers and scaled still pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-"));
  try {
    const out = join(dir, "画像", "sequence");
    const args = ["--renderer", "cpu", "--composition", "Intro", "--scale", "1.5", "--props", '{"phrase":"override"}'];
    const invoke = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...args], {
        stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_FFMPEG: join(dir, "missing"), RENDRIX_FFPROBE: join(dir, "missing") },
      });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { stdout, stderr, code };
    };
    const rendered = await invoke("render-frames", input, out, "--frames", "1-2", "--progress", ...args);
    if (rendered.code !== 0) throw new Error(rendered.stderr);
    expect(JSON.parse(rendered.stdout)).toEqual({ out, format: "png", frames: 2, startFrame: 1, endFrame: 3, fps: 25 });
    expect([...rendered.stderr.matchAll(/"compositionFrame":(\d+)/g)].map(match => Number(match[1]))).toEqual([1, 2]);
    expect((await readdir(out)).sort()).toEqual(["frame-000001.png", "frame-000002.png"]);
    const frames = [];
    for (const frame of [1, 2]) {
      const still = join(dir, `still-${frame}.png`);
      const single = await invoke("still", input, still, "--frame", String(frame), ...args);
      if (single.code !== 0) throw new Error(single.stderr);
      const png = await readFile(join(out, `frame-00000${frame}.png`));
      expect(png.readUInt32BE(16)).toBe(144);
      expect(png.readUInt32BE(20)).toBe(96);
      expect(png.equals(await readFile(still))).toBe(true);
      frames.push(png);
    }
    expect(frames[0]!.equals(frames[1]!)).toBe(false);

    await writeFile(join(out, "frame-000001.png"), "keep original");
    const repeated = await invoke("render-frames", input, out, "--frames", "1-2", ...args);
    expect(repeated.code).toBe(1);
    expect(repeated.stderr).toContain("must not already exist");
    expect(await readFile(join(out, "frame-000001.png"), "utf8")).toBe("keep original");
    await expect(renderFrames({ input, out: join(dir, "bad-range"), renderer: "cpu",
      composition: "Intro", startFrame: 3, endFrame: 5 })).rejects.toThrow("inside the composition");
    expect(await readdir(dir)).not.toContain("bad-range");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("PNG sequence abort stops after a completed frame and leaves it available", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-abort-"));
  try {
    const out = join(dir, "sequence");
    const control = new AbortController();
    const reason = new Error("cancelled deliberately");
    await expect(renderFrames({ input, out, renderer: "cpu", composition: "Intro",
      signal: control.signal, onProgress: () => control.abort(reason) })).rejects.toThrow(reason.message);
    expect(await readdir(out)).toEqual(["frame-000000.png"]);
    expect((await readFile(join(out, "frame-000000.png"))).subarray(1, 4).toString()).toBe("PNG");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("JPEG sequence writes real scaled .jpg files with the same encoding as still", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-jpeg-sequence-"));
  try {
    const out = join(dir, "連番");
    const args = ["--renderer", "cpu", "--composition", "Intro", "--scale", "1.5", "--image-format", "jpeg", "--jpeg-quality", "67"];
    const invoke = async (...argv: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...argv], { stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_FFMPEG: join(dir, "missing"), RENDRIX_FFPROBE: join(dir, "missing") },
      });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { stdout, stderr, code };
    };
    const sequence = await invoke("render-frames", input, "--out", out, "--frames", "1-2", ...args);
    if (sequence.code !== 0) throw new Error(sequence.stderr);
    expect(JSON.parse(sequence.stdout)).toEqual({ out, format: "jpeg", frames: 2, startFrame: 1, endFrame: 3, fps: 25 });
    expect((await readdir(out)).sort()).toEqual(["frame-000001.jpg", "frame-000002.jpg"]);
    for (const frame of [1, 2]) {
      const single = join(dir, `still-${frame}.jpeg`);
      const rendered = await invoke("still", input, single, "--frame", String(frame), ...args);
      if (rendered.code !== 0) throw new Error(rendered.stderr);
      expect(JSON.parse(rendered.stdout)).toMatchObject({ width: 144, height: 96, format: "jpeg" });
      const jpeg = await readFile(join(out, `frame-00000${frame}.jpg`));
      expect([...jpeg.subarray(0, 3)]).toEqual([255, 216, 255]);
      expect([...jpeg.subarray(-2)]).toEqual([255, 217]);
      expect(jpeg.equals(await readFile(single))).toBe(true);
    }
    const low = await renderFrames({ input, out: join(dir, "low"), renderer: "cpu",
      composition: "Intro", imageFormat: "jpeg", jpegQuality: 2, scale: 1.5, startFrame: 1, frames: 1 });
    expect(low.format).toBe("jpeg");
    expect((await readFile(join(low.out, "frame-000001.jpg"))).equals(await readFile(join(out, "frame-000001.jpg")))).toBe(false);

    const rejected = join(dir, "rejected");
    const alpha = await invoke("render-frames", input, "--out", rejected, ...args, "--transparent");
    expect(alpha.code).toBe(1);
    expect(alpha.stderr).toContain("Transparent output requires PNG");
    await expect(renderFrames({ input, out: rejected, jpegQuality: 50 })).rejects.toThrow("JPEG quality requires JPEG image format");
    await expect(renderFrames({ input, out: rejected, imageFormat: "jpeg", jpegQuality: 101 })).rejects.toThrow("0 to 100");
    expect(await readdir(dir)).not.toContain("rejected");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
