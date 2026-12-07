import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { probeLocalImageDimensions } from "../packages/rendrix/src/remotion-image-metadata";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABIAAAAMCAIAAADgcHrrAAAAGElEQVR4nGPkqrjDQDpgIkPPqLZRbUQBAKR7AXaT66rEAAAAAElFTkSuQmCC", "base64");
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAOABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAvUOAA//2Q==", "base64");
const webp = Buffer.from("UklGRkYAAABXRUJQVlA4IDoAAABQAwCdASoYABAAPm0skkWkIqGYBABABsSgB2APwA/AABEQAAD+7CZf//qC0NfL8aL//6MG/yi+WMAA", "base64");

test("dimensions reject remote and non-file inputs before starting FFprobe", async () => {
  for (const src of ["https://localhost/image.png", "pipe:0", "//server/image.png", "file:///tmp/image.png?x=1"]) {
    await expect(probeLocalImageDimensions(src, tmpdir())).rejects.toThrow("local");
  }
  await expect(probeLocalImageDimensions(tmpdir(), tmpdir())).rejects.toThrow("ordinary image file");
});

if (process.env.RENDRIX_FFPROBE || Bun.which("ffprobe")) test("scoped dimensions drive native output layout and support explicit asset mapping", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-dimensions-"));
  try {
    const assets = join(dir, "public");
    const input = join(dir, "scene.jsx");
    const p = join(assets, "画 像.png"), j = join(assets, "asset%03d.bin"), w = join(assets, "badge.webp"), invalid = join(assets, "invalid.png");
    await mkdir(assets);
    await Promise.all([writeFile(p, png), writeFile(j, jpeg), writeFile(w, webp), writeFile(invalid, "not an image")]);
    await expect(probeLocalImageDimensions(invalid, dir)).rejects.toThrow("supports local");
    await writeFile(input, `
import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";
registerRoot(() => <Composition id="AssetSize" component={() => <AbsoluteFill style={{backgroundColor:"blue"}}/>}
  width={32} height={32} fps={20} durationInFrames={2}
  calculateMetadata={async () => {
    const source = staticFile("画 像.png");
    const [png, jpeg, webp] = await Promise.all([getImageDimensions(source),
      getImageDimensions("https://example.invalid/photo"), getImageDimensions("public/badge.webp")]);
    png.width = 100;
    const same = await getImageDimensions(source);
    return {width: same.width + jpeg.width + webp.width, height: same.height + jpeg.height + webp.height};
  }} />);`);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const map = join(dir, "map.json");
    await writeFile(map, JSON.stringify({ "https://example.invalid/photo": j }));
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe",
        env: { ...process.env, RENDRIX_ASSET_MAP: map } });
      const [out, err, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exit) throw new Error(err);
      return JSON.parse(out);
    };
    expect(await run("compositions", input, "--remotion-entry")).toEqual([
      { id: "AssetSize", folder: [], width: 62, height: 42, fps: 20, durationInFrames: 2 },
    ]);
    if (process.env.RENDRIX_ENGINE) {
      const out = join(dir, "result.png");
      await run("still", input, "--remotion-entry", "--renderer", "cpu", "--composition", "AssetSize", "--out", out);
      const bytes = await readFile(out);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([62, 42]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
