import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCancelSignal, renderFrames } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./composition-fixture.tsx", import.meta.url));

test("export CLI rejects repeated destination options before evaluating the input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-destination-"));
  try {
    const missing = join(dir, "not-present.tsx");
    for (const command of ["render", "still", "render-frames"]) {
      const first = join(dir, "first");
      const second = join(dir, "second");
      for (const flags of [
        ["--out", first, "--out", second],
        ["--output=" + first, "--output", second],
        ["--out", first, "--output=" + second],
      ]) {
        const result = Bun.spawnSync([process.execPath, cli, command, missing, "Intro", ...flags],
          { stdout: "pipe", stderr: "pipe" });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr.toString()).toContain("Specify the output only once");
        expect(result.stderr.toString()).not.toContain("Cannot find module");
      }
    }
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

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
    expect(rendered.stderr.split(/\r?\n/).filter(line => line.startsWith("Rendrix status ")))
      .toEqual(['Rendrix status {"phase":"complete"}']);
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

    const sparse = join(dir, "sparse");
    const skipped = await invoke("render-frames", input, "--out", sparse,
      "--frames", "2-2,0", "--image-sequence-pattern", "shot-[frame].[ext]", "--progress", ...args);
    if (skipped.code !== 0) throw new Error(skipped.stderr);
    expect(JSON.parse(skipped.stdout)).toEqual({ out: sparse, format: "png", frames: 2, startFrame: 0, endFrame: 3, fps: 25 });
    expect([...skipped.stderr.matchAll(/"compositionFrame":(\d+)/g)].map(match => Number(match[1]))).toEqual([0, 2]);
    expect((await readdir(sparse)).sort()).toEqual(["shot-0.png", "shot-2.png"]);
    expect(await readFile(join(sparse, "shot-2.png"))).toEqual(frames[1]!);

    const alternate = join(dir, "spaced directory");
    const positionalArgs = ["--renderer", "cpu", "--scale", "1.5", "--props", '{"phrase":"override"}'];
    const withAlias = await invoke("render-frames", input, "Intro", "--output", alternate, "--frames", "1-2", ...positionalArgs);
    if (withAlias.code !== 0) throw new Error(withAlias.stderr);
    expect(JSON.parse(withAlias.stdout)).toEqual({ out: alternate, format: "png", frames: 2, startFrame: 1, endFrame: 3, fps: 25 });
    expect(await readFile(join(alternate, "frame-000001.png"))).toEqual(frames[0]!);

    const positionalOutput = join(dir, "positional-output");
    const withBothPositionals = await invoke("render-frames", input, "Intro", positionalOutput, "--frames", "2-2", ...positionalArgs);
    if (withBothPositionals.code !== 0) throw new Error(withBothPositionals.stderr);
    expect(await readFile(join(positionalOutput, "frame-000002.png"))).toEqual(frames[1]!);

    const invalid = join(dir, "duplicate-output");
    const duplicateOutput = await invoke("render-frames", input, "Intro", invalid, "--output", alternate, ...positionalArgs);
    expect(duplicateOutput.code).toBe(1);
    expect(duplicateOutput.stderr).toContain("Specify the output only once");
    const duplicateComposition = await invoke("render-frames", input, "Intro", "--output", invalid, ...args);
    expect(duplicateComposition.code).toBe(1);
    expect(duplicateComposition.stderr).toContain("Specify the composition ID only once");
    expect(await readdir(dir)).not.toContain("duplicate-output");

    const counted = join(dir, "counted");
    const legacyCount = await invoke("render-frames", input, counted, "--frames", "2", ...args);
    if (legacyCount.code !== 0) throw new Error(legacyCount.stderr);
    expect(JSON.parse(legacyCount.stdout)).toMatchObject({ frames: 2, startFrame: 0, endFrame: 2, format: "png" });
    expect((await readdir(counted)).sort()).toEqual(["frame-000000.png", "frame-000001.png"]);
    expect(await readFile(join(sparse, "shot-0.png"))).toEqual(await readFile(join(counted, "frame-000000.png")));

    for (const [flags, reason] of [
      [["--frames", "0,0-1"], "must not overlap"],
      [["--frames", "0,2", "--start", "0"], "Do not combine a frame range list"],
      [["--frames", "0,2", "--every-nth-frame", "2"], "list of individual frames"],
      [["--frames", "0,2", "--image-sequence-pattern", "../shot-[frame].[ext]"], "portable filename"],
    ] as const) {
      const bad = join(dir, "invalid-sparse");
      const rejected = await invoke("render-frames", input, bad, ...args, ...flags);
      expect(rejected.code).toBe(1);
      expect(rejected.stderr).toContain(reason);
      expect(await readdir(dir)).not.toContain("invalid-sparse");
    }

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

test.skipIf(!engine)("lossless WebP stills and sequences match decoded PNG RGBA", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webp-sequence-"));
  try {
    const source = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));
    const args = ["--remotion-entry", "--composition", "Overlay", "--renderer", "cpu", "--scale", "1.5", "--transparent"];
    const invoke = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...args], {
        stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_FFMPEG: join(dir, "missing"), RENDRIX_FFPROBE: join(dir, "missing") },
      });
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { stdout, stderr, code };
    };
    const out = join(dir, "sequence");
    const png = join(dir, "still.png");
    const webp = join(dir, "still.WEBP");
    const sequence = await invoke("render-frames", source, out, "--frames", "0-1", "--image-format", "webp", ...args);
    if (sequence.code !== 0) throw new Error(sequence.stderr);
    expect(JSON.parse(sequence.stdout)).toEqual({ out, format: "webp", frames: 2, startFrame: 0, endFrame: 2, fps: 30 });
    expect((await readdir(out)).sort()).toEqual(["frame-000000.webp", "frame-000001.webp"]);
    for (const [target, format] of [[png, "png"], [webp, "webp"]] as const) {
      const still = await invoke("still", source, target, "--frame", "1", "--image-format", format, ...args);
      if (still.code !== 0) throw new Error(still.stderr);
      expect(JSON.parse(still.stdout)).toMatchObject({ frame: 1, format, width: 72, height: 36 });
    }
    const bytes = await readFile(webp);
    expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
    expect(bytes.subarray(8, 16).toString()).toBe("WEBPVP8L");
    expect(bytes.equals(await readFile(join(out, "frame-000001.webp")))).toBe(true);
    const decode = async (path: string) => {
      const child = Bun.spawn([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", path,
        "-threads", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "-"], { stdout: "pipe", stderr: "inherit" });
      const [bytes, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), child.exited]);
      expect(code).toBe(0);
      return Buffer.from(bytes);
    };
    const rgba = await decode(webp);
    expect(rgba.length).toBe(72 * 36 * 4);
    expect(rgba.equals(await decode(png))).toBe(true);
    expect([127, 128]).toContain(rgba[(2 * 72 + 28) * 4 + 3]);
    expect(rgba.at(-1)).toBe(0);
    const wrong = await invoke("still", source, join(dir, "wrong.png"), "--image-format", "webp", ...args);
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain(".webp extension");
    await expect(renderFrames({ input: source, out: join(dir, "bad"), imageFormat: "webp", jpegQuality: 80 }))
      .rejects.toThrow("JPEG quality requires JPEG image format");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("Remotion-style sequence uses actual sparse frames, portable naming, and JPEG by default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-alias-"));
  const entry = fileURLToPath(new URL("./fixtures/remotion-scope/freeze.jsx", import.meta.url));
  const invoke = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, cli, ...args, "--renderer", "cpu"], {
      stdout: "pipe", stderr: "pipe",
      env: { ...process.env, RENDRIX_FFMPEG: join(dir, "unavailable"), RENDRIX_FFPROBE: join(dir, "unavailable") },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, code };
  };
  try {
    const def = join(dir, "defaults");
    const defaults = await invoke("render", input, "Intro", "--output", def, "--sequence", "--frames", "2");
    if (defaults.code) throw new Error(defaults.stderr);
    expect(JSON.parse(defaults.stdout)).toMatchObject({ format: "jpeg", frames: 1, startFrame: 2, endFrame: 3 });
    expect(await readdir(def)).toEqual(["element-2.jpeg"]);
    expect([...(await readFile(join(def, "element-2.jpeg"))).subarray(0, 3)]).toEqual([255, 216, 255]);

    const out = join(dir, "画像");
    const result = await invoke("render", entry, "HoldClock", out, "--sequence", "--remotion-entry",
      "--frames", "4-,0,2-3", "--image-format", "png", "--image-sequence-pattern", "shot_[frame]_[frame].[ext]",
      "--transparent", "--scale", "1.5", "--progress");
    if (result.code) throw new Error(result.stderr);
    expect(JSON.parse(result.stdout)).toEqual({ out, format: "png", frames: 5, startFrame: 0, endFrame: 6, fps: 12 });
    expect([...result.stderr.matchAll(/"compositionFrame":(\d+)/g)].map(match => Number(match[1]))).toEqual([0, 2, 3, 4, 5]);
    expect((await readdir(out)).sort()).toEqual(["shot_0_0.png", "shot_2_2.png", "shot_3_3.png", "shot_4_4.png", "shot_5_5.png"]);
    for (const frame of [0, 2, 3, 4, 5]) {
      const still = join(dir, `still-${frame}.png`);
      const rendered = await invoke("still", entry, still, "--remotion-entry", "--composition", "HoldClock", "--frame", String(frame), "--transparent", "--scale", "1.5");
      if (rendered.code) throw new Error(rendered.stderr);
      expect(await readFile(join(out, `shot_${frame}_${frame}.png`))).toEqual(await readFile(still));
    }
    for (const [flags, reason] of [
      [["--image-sequence-pattern", "../escape-[frame].[ext]"], "portable filename"],
      [["--image-sequence-pattern", "one.[ext]"], "must contain [frame]"],
      [["--frames", "0,0-2"], "not overlap"],
      [["--frames", "2-,3"], "not overlap"],
      [["--frames", "0,999"], "inside the composition"],
      [["--codec", "h264"], "Video-only flags"],
    ] as const) {
      const bad = join(dir, "bad");
      const rejected = await invoke("render", input, "--sequence", "--out", bad, "--composition", "Intro", ...flags);
      expect(rejected.code).toBe(1);
      expect(rejected.stderr).toContain(reason);
      expect(await readdir(dir)).not.toContain("bad");
    }
    const automatic = join(dir, "automatic");
    const explicit = join(dir, "explicit");
    for (const [destination, extra] of [[automatic, []], [explicit, ["--sequence", "--image-format", "png"]]] as const) {
      const run = await invoke("render", entry, "HoldClock", destination, ...extra,
        "--remotion-entry", "--frames=4,0,2", "--image-sequence-pattern", "frame-[frame].[ext]");
      if (run.code) throw new Error(run.stderr);
      expect(JSON.parse(run.stdout)).toEqual({ out: destination, format: "png", frames: 3, startFrame: 0, endFrame: 5, fps: 12 });
      expect((await readdir(destination)).sort()).toEqual(["frame-0.png", "frame-2.png", "frame-4.png"]);
    }
    for (const name of await readdir(automatic)) {
      expect(await readFile(join(automatic, name))).toEqual(await readFile(join(explicit, name)));
    }
    const mistakenPath = join(dir, "not-a-directory.mp4");
    const mistaken = await invoke("render", input, "Intro", mistakenPath, "--frames=0,2");
    expect(mistaken.code).toBe(1);
    expect(mistaken.stderr).toContain("new directory instead of a media filename");
    expect(await readdir(dir)).not.toContain("not-a-directory.mp4");
    const overlap = await invoke("render", input, "Intro", join(dir, "overlap"), "--frames=0,0");
    expect(overlap.code).toBe(1);
    expect(overlap.stderr).toContain("not overlap");
    expect(await readdir(dir)).not.toContain("overlap");

    const exists = await invoke("render", input, "--sequence", "--out", def, "--composition", "Intro");
    expect(exists.code).toBe(1);
    expect(exists.stderr).toContain("must not already exist");
    expect(await readdir(def)).toEqual(["element-2.jpeg"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("sequence frame names pad through the last selected source frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-padding-"));
  try {
    const out = join(dir, "frames");
    const result = await renderFrames({
      input: fileURLToPath(new URL("../examples/intro.tsx", import.meta.url)),
      out, renderer: "cpu", scale: 0.25, imageFormat: "png",
      imageSequencePattern: "element-[frame].[ext]",
      frameRanges: [{ startFrame: 2, endFrame: 3 }, { startFrame: 101, endFrame: 102 }],
    });
    expect(result).toMatchObject({ frames: 2, startFrame: 2, endFrame: 102 });
    expect((await readdir(out)).sort()).toEqual(["element-002.png", "element-101.png"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("image sequences select and render frames with per-export composition overrides", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-config-"));
  try {
    const entry = join(dir, "entry.jsx");
    await writeFile(entry, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame, useVideoConfig} from "remotion";
      function Scene() {
        const {width, height, fps, durationInFrames} = useVideoConfig();
        const frame = useCurrentFrame();
        const valid = width === 81 && height === 49 && fps === 24 && durationInFrames === 5;
        return <AbsoluteFill style={{backgroundColor: !valid ? "#ff00ff" : frame === 4 ? "#ff0000" : "#0000ff"}} />;
      }
      registerRoot(() => <Composition id="Variant" component={Scene} width={80} height={48}
        fps={12} durationInFrames={8} calculateMetadata={() => ({width: 60, durationInFrames: 3})} />);
    `);
    const base = ["--renderer", "cpu", "--remotion-entry", "--composition", "Variant"];
    const flags = ["--width", "81", "--height", "49", "--fps", "24", "--duration", "5"];
    const invoke = async (...args: string[]) => {
      const p = Bun.spawn([process.execPath, cli, ...args, ...base, ...flags], { stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return {stdout, stderr, code};
    };
    const alias = join(dir, "alias"), native = join(dir, "native"), api = join(dir, "api");
    const variants = [
      [alias, "element-4.png", ["render", entry, "--sequence", "--frames", "1,4-", "--image-format", "png"]],
      [native, "frame-000004.png", ["render-frames", entry, "--frames", "3-"]],
    ] as const;
    for (const [out, filename, cmd] of variants) {
      const result = await invoke(...cmd, "--out", out);
      if (result.code !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout)).toMatchObject({ out, fps: 24, frames: 2, endFrame: 5 });
      const png = await readFile(join(out, filename));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([81, 49]);
    }
    const apiResult = await renderFrames({input: entry, out: api, renderer: "cpu", remotionEntry: true,
      composition: "Variant", startFrame: 4, configOverrides: {width: 81, height: 49, fps: 24, durationInFrames: 5}});
    expect(apiResult).toMatchObject({fps: 24, frames: 1, startFrame: 4, endFrame: 5});
    const still = join(dir, "still.png");
    const single = await invoke("still", entry, still, "--frame", "-1");
    if (single.code !== 0) throw new Error(single.stderr);
    const expected = await readFile(still);
    for (const [out, filename] of [...variants, [api, "frame-000004.png"]] as const) {
      expect((await readFile(join(out, filename))).equals(expected)).toBe(true);
    }
    const bad = join(dir, "bad");
    const invalid = await invoke("render", entry, "--out", bad, "--sequence", "--frames", "5-");
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain("inside the composition");
    expect(await readdir(dir)).not.toContain("bad");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("CLI adds disjoint batches with stable names and rejects known collisions before writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-batch-seq-"));
  const entry = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const out = join(root, "画像");
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, cli, ...args, "--renderer", "cpu", "--remotion-entry",
      "--composition", "Samples", "--image-sequence-pattern", "shot-[frame].[ext]", "--image-format", "png",
    ], { stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  };
  try {
    const first = await run("render-frames", entry, out, "--frames", "3-3", "--no-overwrite");
    if (first.code) throw new Error(first.stderr);
    const firstImage = await readFile(join(out, "shot-003.png"));
    await writeFile(join(out, "notes.txt"), "keep this");
    const next = await run("render", entry, out, "--sequence", "--frames", "110-",
      "--overwrite=false", "--progress");
    if (next.code) throw new Error(next.stderr);
    expect(JSON.parse(next.stdout)).toMatchObject({ frames: 2, startFrame: 110, endFrame: 112 });
    expect((await readdir(out)).sort()).toEqual(["notes.txt", "shot-003.png", "shot-110.png", "shot-111.png"]);
    expect(await readFile(join(out, "shot-003.png"))).toEqual(firstImage);
    expect((await readFile(join(out, "shot-110.png"))).subarray(1, 4).toString()).toBe("PNG");

    const collision = await run("render", entry, out, "--frames", "1,110", "--no-overwrite", "--progress");
    expect(collision.code).not.toBe(0);
    expect(collision.stderr).toContain("Image sequence output already exists:");
    expect(collision.stderr).toContain("shot-110.png");
    expect(collision.stderr).not.toContain("Rendrix progress ");
    expect(collision.stderr).not.toContain('{"phase":"complete"}');
    expect((await readdir(out)).sort()).toEqual(["notes.txt", "shot-003.png", "shot-110.png", "shot-111.png"]);
    expect(await readFile(join(out, "notes.txt"), "utf8")).toBe("keep this");

    const defaultPolicy = await run("render-frames", entry, out, "--frames", "4-4");
    expect(defaultPolicy.code).not.toBe(0);
    expect(defaultPolicy.stderr).toContain("must not already exist");
    if (process.platform !== "win32") {
      const alias = join(root, "link");
      await symlink(out, alias, "dir");
      const linked = await run("render-frames", entry, alias, "--frames", "4-4", "--no-overwrite");
      expect(linked.code).not.toBe(0);
      expect(linked.stderr).toContain("not a file or symlink");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("sequence append never replaces a competitor arriving after preflight", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-seq-collide-"));
  try {
    const out = join(root, "frames");
    await mkdir(out);
    const second = join(out, "frame-000002.png");
    await expect(renderFrames({ input, out, composition: "Intro", renderer: "cpu",
      startFrame: 1, endFrame: 3, reuseOutputDir: true, onProgress: ({ compositionFrame }) => {
        if (compositionFrame === 1) writeFileSync(second, "other export", { flag: "wx" });
      },
    })).rejects.toThrow("without overwriting");
    expect((await readdir(out)).sort()).toEqual(["frame-000001.png", "frame-000002.png"]);
    expect((await readFile(join(out, "frame-000001.png"))).subarray(1, 4).toString()).toBe("PNG");
    expect(await readFile(second, "utf8")).toBe("other export");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("composition frame export reports readiness before the first selected image", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-sequence-start-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const outputDir = join(root, "frames");
  const options = { input, composition: { id: "Samples" }, renderer: "cpu", imageFormat: "png", outputDir,
    frameRange: [[3, 3], [110, null]] } as const;
  try {
    const events: (number | string)[] = [];
    await expect(renderFrames({ ...options, onStart() { throw new Error("declined before images"); } }))
      .rejects.toThrow("declined before images");
    expect(await readdir(root)).toEqual([]);
    const result = await renderFrames({ ...options,
      onStart(data) {
        expect(data).toEqual({ frameCount: 3, parallelEncoding: false, resolvedConcurrency: 1 });
        events.push("start");
      },
      onFrameUpdate(_count, source) { events.push(source); },
    });
    expect(result.frameCount).toBe(3);
    expect(events).toEqual(["start", 3, 110, 111]);
    expect((await readdir(outputDir)).sort()).toEqual(["element-0.png", "element-1.png", "element-2.png"]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30000);

test.skipIf(!engine)("composition frame export reuses a caller-owned empty directory without clobbering files", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-existing-frame-dir-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const options = { input, composition: { id: "Samples" }, renderer: "cpu", imageFormat: "png", frames: [3, 6] } as const;
  try {
    const outputDir = await mkdtemp(join(root, "created-"));
    await expect(renderFrames({ ...options, outputDir, onStart() { throw new Error("declined before first frame"); } }))
      .rejects.toThrow("declined before first frame");
    expect(await readdir(outputDir)).toEqual([]);
    await expect(renderFrames({ input, out: outputDir, renderer: "cpu", remotionEntry: true, composition: "Samples",
      startFrame: 3, endFrame: 4 })).rejects.toThrow("must not already exist");
    expect(await readdir(outputDir)).toEqual([]);
    const ok = await renderFrames({ ...options, outputDir });
    expect(ok).toMatchObject({ frameCount: 2, startFrame: 3, endFrame: 7 });
    expect((await readdir(outputDir)).sort()).toEqual(["element-3.png", "element-6.png"]);
    const first = await readFile(join(outputDir, "element-3.png"));
    expect(first.subarray(1, 4).toString()).toBe("PNG");
    await expect(renderFrames({ ...options, outputDir })).rejects.toThrow("must not already exist");
    expect(await readFile(join(outputDir, "element-3.png"))).toEqual(first);

    const collision = await mkdtemp(join(root, "collision-"));
    await expect(renderFrames({ ...options, outputDir: collision, onStart() {
      writeFileSync(join(collision, "element-3.png"), "other export");
    } })).rejects.toThrow("without overwriting");
    expect(await readdir(collision)).toEqual(["element-3.png"]);
    expect(await readFile(join(collision, "element-3.png"), "utf8")).toBe("other export");

    const partial = await mkdtemp(join(root, "partial-"));
    const control = makeCancelSignal();
    await expect(renderFrames({ ...options, outputDir: partial, cancelSignal: control.cancelSignal,
      onFrameUpdate: () => { control.cancel(); } })).rejects.toThrow("Rendrix render cancelled");
    expect(await readdir(partial)).toEqual(["element-3.png"]);
    expect(await readFile(join(partial, "element-3.png"))).toEqual(first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test("composition frame buffers require exactly one output destination", async () => {
  const base = {input: "not-loaded.tsx", composition: {id: "Samples"}};
  await expect(renderFrames({ ...base, outputDir: null } as never)).rejects.toThrow("requires an onFrameBuffer function");
  await expect(renderFrames({ ...base, outputDir: null, onFrameBuffer: true } as never))
    .rejects.toThrow("requires an onFrameBuffer function");
  await expect(renderFrames({ ...base, outputDir: "unused", onFrameBuffer() {} } as never))
    .rejects.toThrow("not both");
  const control = makeCancelSignal();
  control.cancel();
  await expect(renderFrames({ ...base, outputDir: null, onFrameBuffer() {}, cancelSignal: control.cancelSignal }))
    .rejects.toThrow("Rendrix render cancelled");
});

test.skipIf(!engine)("native frame buffers match file output and await each callback in source order", async () => {
  const root = await mkdtemp(join(tmpdir(), "rendrix-compare-frame-buffer-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const base = {input, composition: {id: "Samples"}, renderer: "cpu", frameRange: [3, 8], everyNthFrame: 3} as const;
  try {
    for (const [imageFormat, signature] of [["png", "89504e47"], ["jpeg", "ffd8ff"], ["webp", "52494646"]] as const) {
      const disk = await renderFrames({ ...base, imageFormat, outputDir: join(root, imageFormat) });
      const events: string[] = [];
      const held: Buffer[] = [];
      const report = await renderFrames({ ...base, imageFormat, outputDir: null,
        onStart({frameCount}) { events.push(`start ${frameCount}`); },
        async onFrameBuffer(buffer, source) {
          expect(Buffer.isBuffer(buffer)).toBe(true);
          expect(buffer.subarray(0, signature.length / 2).toString("hex")).toBe(signature);
          if (imageFormat === "webp") expect(buffer.subarray(8, 12).toString()).toBe("WEBP");
          expect(buffer).toEqual(await readFile(join(disk.out, `element-${held.length}.${imageFormat}`)));
          held.push(buffer);
          events.push(`buffer ${source}`);
          await Bun.sleep(5);
          events.push(`done ${source}`);
        },
        onFrameUpdate(count, source) { events.push(`update ${count} ${source}`); },
      });
      expect(report).toEqual({...disk, out: null});
      expect(events).toEqual(["start 2", "buffer 3", "done 3", "update 1 3", "buffer 6", "done 6", "update 2 6"]);
      expect(held[0]).toEqual(await readFile(join(disk.out, `element-0.${imageFormat}`)));
      expect(held[0]!.equals(held[1]!)).toBe(false);
    }
    expect((await readdir(root)).sort()).toEqual(["jpeg", "png", "webp"]);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
}, 30000);

test.skipIf(!engine)("native frame buffers stop on callback rejection, timeout, or cancellation", async () => {
  const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const base = {input, composition: {id: "Samples"}, renderer: "cpu", outputDir: null, imageFormat: "png", frames: [3, 6]} as const;
  const stall = () => new Promise<void>(() => {});
  const control = makeCancelSignal();
  const seen: number[] = [];
  const progress: number[] = [];
  const track = (_count: number, frame: number) => { progress.push(frame); };
  await expect(renderFrames({ ...base, onFrameUpdate: track, onFrameBuffer(_buffer, frame) {
    seen.push(frame);
    throw new Error("consumer rejected image");
  } })).rejects.toThrow("consumer rejected image");
  await expect(renderFrames({ ...base, onFrameUpdate: track, timeoutMs: 1500, onFrameBuffer(_buffer, frame) {
    seen.push(frame);
    return stall();
  } })).rejects.toThrow("onFrameBuffer for frame 3");
  await expect(renderFrames({ ...base, onFrameUpdate: track, cancelSignal: control.cancelSignal, onFrameBuffer(_buffer, frame) {
    seen.push(frame);
    setTimeout(control.cancel, 20);
    return stall();
  } })).rejects.toThrow("Rendrix render cancelled");
  expect(seen).toEqual([3, 3, 3]);
  expect(progress).toEqual([]);
  const report = await renderFrames({ ...base, onFrameUpdate: track, onFrameBuffer(_buffer, frame) {
    seen.push(frame);
  } });
  expect(report).toMatchObject({out: null, frameCount: 2});
  expect(seen).toEqual([3, 3, 3, 3, 6]);
  expect(progress).toEqual([3, 6]);
}, 30000);

test("image sequence sampling validates the step and conflicts before scene loading", async () => {
  const options = { input: "not-loaded.tsx", out: "unused" };
  for (const everyNthFrame of [0, -1, 2.5, NaN, Infinity, 2 ** 32]) {
    await expect(renderFrames({ ...options, everyNthFrame })).rejects.toThrow("positive integer");
  }
  const shaped = { input: options.input, composition: { id: "Samples" }, outputDir: options.out };
  const mixed = { ...shaped, frames: [0, 2], everyNthFrame: 2 };
  await expect(renderFrames(mixed as never)).rejects.toThrow("Do not combine frames with everyNthFrame");
  for (const [args, message] of [
    [["render-frames", options.input, options.out, "--every-nth-frame", "0"], "positive integer"],
    [["render", options.input, options.out, "--frames", "0,2", "--every-nth-frame", "2"], "list of individual frames"],
  ] as const) {
    const proc = Bun.spawnSync([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode).not.toBe(0);
    expect(proc.stderr.toString()).toContain(message);
  }
});

test.skipIf(!engine)("CLI and composition adapter sample actual frames without changing the source clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sampled-images-"));
  const input = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  const native = join(dir, "native");
  const shaped = join(dir, "shaped");
  const expected = [3, 6, 109];
  try {
    const child = Bun.spawn([process.execPath, cli, "render", input, "Samples", native,
      "--remotion-entry", "--sequence", "--frames", "3-7,109-", "--every-nth-frame", "3",
      "--image-format", "png", "--transparent", "--renderer", "cpu", "--progress"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (status) throw new Error(err);
    expect(JSON.parse(out)).toMatchObject({ frames: 3, startFrame: 3, endFrame: 112, fps: 12 });
    expect([...err.matchAll(/"compositionFrame":(\d+)/g)].map(m => +m[1]!)).toEqual(expected);

    let total = 0;
    const frames: number[] = [];
    const selection = { input, composition: { id: "Samples" }, renderer: "cpu", imageFormat: "png",
      frameRange: [[3, 7], [109, null]], everyNthFrame: 3 } as const;
    const report = await renderFrames({ ...selection, outputDir: shaped,
      onStart(data) { total = data.frameCount; },
      onFrameUpdate(count, frame) {
        expect(total).toBe(expected.length);
        expect(count).toBe(frames.length + 1);
        frames.push(frame);
      },
    });
    expect(report.frameCount).toBe(3);
    expect(frames).toEqual(expected);
    expect((await readdir(native)).sort()).toEqual(["element-003.png", "element-006.png", "element-109.png"]);
    expect((await readdir(shaped)).sort()).toEqual(["element-0.png", "element-1.png", "element-2.png"]);
    for (const [i, frame] of expected.entries()) {
      const actual = await readFile(join(shaped, `element-${i}.png`));
      expect(actual.equals(await readFile(join(native, `element-${String(frame).padStart(3, "0")}.png`)))).toBe(true);
      const full = await renderFrames({ input, composition: { id: "Samples" }, renderer: "cpu", imageFormat: "png",
        outputDir: join(dir, `only-${frame}`), frames: [frame] });
      expect(actual.equals(await readFile(join(full.out, `element-${frame}.png`)))).toBe(true);
    }
    const direct = join(dir, "direct");
    const standalone = Bun.spawnSync([process.execPath, cli, "render-frames", input, direct, "--composition", "Samples",
      "--remotion-entry", "--frames", "3-7", "--every-nth-frame", "3", "--renderer", "cpu"],
    { stdout: "pipe", stderr: "pipe" });
    if (standalone.exitCode) throw new Error(standalone.stderr.toString());
    expect(JSON.parse(standalone.stdout.toString())).toMatchObject({ frames: 2, startFrame: 3, endFrame: 8 });
    expect((await readdir(direct)).sort()).toEqual(["frame-000003.png", "frame-000006.png"]);
    const count = await renderFrames({ ...selection, outputDir: join(dir, "one"), frameRange: [10, 30], everyNthFrame: 100 });
    expect(count.frameCount).toBe(1);
    expect(await readdir(count.out)).toEqual(["element-0.png"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);

test("image-sequence cancellation and Matroska filename are checked before loading the scene", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-preflight-"));
  try {
    const entry = join(dir, "never-load.tsx");
    const outputDir = join(dir, "frames");
    const token = makeCancelSignal();
    const options = { input: entry, composition: {id: "NotLoaded"}, outputDir, frames: [0] };
    token.cancel();
    await expect(renderFrames({ ...options, cancelSignal: token.cancelSignal })).rejects.toThrow("Rendrix render cancelled");
    await expect(renderFrames({ ...options, cancelSignal: token.cancelSignal, signal: new AbortController().signal }))
      .rejects.toThrow("Pass either signal or cancelSignal");
    const forbidden = join(dir, "cut.MKV");
    const proc = Bun.spawnSync([process.execPath, cli, "render", entry, "--output", forbidden, "--frames=0,2"],
      { stdout: "pipe", stderr: "pipe" });
    expect(proc.exitCode).toBe(1);
    expect(proc.stderr.toString()).toContain("new directory instead of a media filename");
    expect(await readdir(dir)).toEqual([]);
  } finally { await rm(dir, {recursive: true, force: true}); }
});

test.skipIf(!engine)("image sequences stop while a frame callback is pending and retain the published image", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-callback-"));
  const entry = fileURLToPath(new URL("./fixtures/remotion-frames-adapter/index.jsx", import.meta.url));
  try {
    const options = { input: entry, composition: {id: "Samples"}, renderer: "cpu", imageFormat: "png", frames: [3, 6] } as const;
    const stall = () => new Promise<void>(() => {});
    const control = makeCancelSignal();
    const cancelled = join(dir, "cancelled");
    await expect(renderFrames({ ...options, outputDir: cancelled, cancelSignal: control.cancelSignal,
      onFrameUpdate(count, frame) {
        expect([count, frame]).toEqual([1, 3]);
        setTimeout(control.cancel, 20);
        return stall();
      },
    })).rejects.toThrow("Rendrix render cancelled");
    const timed = join(dir, "timed");
    await expect(renderFrames({ ...options, outputDir: timed, timeoutMs: 1500, onFrameUpdate: stall }))
      .rejects.toThrow("onFrameUpdate for frame 3");
    for (const path of [cancelled, timed]) {
      expect(await readdir(path)).toEqual(["element-3.png"]);
      expect((await readFile(join(path, "element-3.png"))).subarray(1, 4).toString()).toBe("PNG");
    }
    expect(await readFile(join(timed, "element-3.png"))).toEqual(await readFile(join(cancelled, "element-3.png")));
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);

test.skipIf(!engine)("failed first image removes only the empty reservation and the real CLI can retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-retry-"));
  try {
    const entry = join(dir, "entry.jsx");
    const out = join(dir, "frames");
    await writeFile(entry, `
      import React from "react";
      import {Composition, registerRoot} from "remotion";
      const Scene = ({fail}) => {
        if (fail) throw new Error("first image failure");
        return <div style={{backgroundColor: "blue", width: 64, height: 64}} />;
      };
      registerRoot(() => <Composition id="Retry" component={Scene} durationInFrames={2} width={64} height={64} fps={30} />);
    `);
    const invoke = (fail: boolean) => Bun.spawnSync([process.execPath, cli, "render-frames", entry,
      "--out", out, "--composition", "Retry", "--remotion-entry", "--renderer", "cpu", "--frames", "0-0",
      "--props", JSON.stringify({fail})], { stdout: "pipe", stderr: "pipe" });
    const failure = invoke(true);
    expect(failure.exitCode).toBe(1);
    expect(failure.stderr.toString()).toContain("first image failure");
    expect(await readdir(dir)).toEqual(["entry.jsx"]);
    const retry = invoke(false);
    if (retry.exitCode !== 0) throw new Error(retry.stderr.toString());
    expect(await readdir(out)).toEqual(["frame-000000.png"]);
    expect((await readFile(join(out, "frame-000000.png"))).subarray(1, 4).toString()).toBe("PNG");
  } finally { await rm(dir, {recursive: true, force: true}); }
}, 30000);
