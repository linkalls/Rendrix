import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";
import { createRemotionStaticFile, createRemotionStaticFiles } from "../packages/rendrix/src/remotion-assets";

// Two by two opaque green PNG, generated for this test.
const green = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGNk+M/wn4GBgYGJAQoAHhgCAu/QjeYAAAAASUVORK5CYII=", "base64");
const source = `
import React from "react";
import { Composition, Img, getStaticFiles as fromCore, registerRoot, staticFile } from "remotion";
import { getStaticFiles } from "@remotion/studio";
const asset = getStaticFiles().find(({name}) => name === "画像/緑 #%.png");
const image = asset?.src ?? staticFile("/画像/緑 #%.png");
if (image !== staticFile("/画像/緑 #%.png") || fromCore()[0]?.src !== image) {
  throw new Error("Static file inventory does not match staticFile");
}
const Scene = () => <Img src={image} width={80} height={48} style={{ display: "block" }} />;
function Root() { return <Composition id="Asset" component={Scene} width={80} height={48} fps={10} durationInFrames={1} />; }
registerRoot(Root);`;

async function project(use: (paths: { input: string; dest: string; custom: string; root: string }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "rendrix-assets-"));
  try {
    const dest = join(root, "public"), custom = join(root, "media");
    await mkdir(join(root, "src", "nested"), { recursive: true });
    for (const p of [dest, custom]) {
      await mkdir(join(p, "画像"), { recursive: true });
      await writeFile(join(p, "画像", "緑 #%.png"), green);
    }
    const input = join(root, "src", "nested", "entry.jsx");
    await writeFile(join(root, "package.json"), '{"name":"native-remotion-assets"}');
    await writeFile(input, source);
    await use({ input, dest, custom, root });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("Remotion entry resolves a nearest package public dir and an explicit alternative", async () => {
  await project(async ({ input, dest, custom }) => {
    const names = async (publicDir?: string) => (await listCompositions(input, { remotionEntry: true, publicDir })).map(x => x.id);
    expect(await names()).toEqual(["Asset"]);
    const file = createRemotionStaticFile(dest)("画像/緑 #%.png");
    expect(fileURLToPath(file).split(/[\\/]/).at(-1)!).toBe("緑 #%.png");
    await rm(dest, { recursive: true });
    expect(await names(custom)).toEqual(["Asset"]);
    await expect(names()).rejects.toThrow(/staticFile could not find/);
    expect(() => createRemotionStaticFile(custom)("../not-public.png")).toThrow("inside the public directory");
    expect(() => createRemotionStaticFile(custom)("画像")).toThrow("must be a file");
    await expect(listCompositions(input, { publicDir: custom })).rejects.toThrow("publicDir requires Remotion entry mode");
  });
});

test("static file snapshots are sorted, isolated, and skip outside links", async () => {
  await project(async ({ dest, custom, root }) => {
    await writeFile(join(dest, "a.json"), "{}");
    if (process.platform !== "win32") {
      await symlink(join(custom, "画像", "緑 #%.png"), join(dest, "outside.png"));
      await symlink(dest, join(dest, "cycle"));
    }
    const getFiles = createRemotionStaticFiles(dest);
    const files = getFiles();
    expect(files.map(x => x.name)).toEqual(["a.json", "画像/緑 #%.png"]);
    expect(files[1]).toMatchObject({
      src: createRemotionStaticFile(dest)("画像/緑 #%.png"),
      sizeInBytes: green.length,
      lastModified: expect.any(Number),
    });
    files[0].name = "changed";
    await writeFile(join(dest, "new.txt"), "");
    expect(getFiles().map(x => x.name)).toEqual(["a.json", "画像/緑 #%.png"]);
    expect(createRemotionStaticFiles(dest)().map(x => x.name)).toEqual(["a.json", "new.txt", "画像/緑 #%.png"]);
    expect(createRemotionStaticFiles(join(root, "missing"))()).toEqual([]);
  });
});

if (process.env.RENDRIX_ENGINE) test("Remotion Img decodes the Unicode public asset into native CPU frames", async () => {
  await project(async ({ input, root }) => {
    const raw = join(root, "frames.rgba");
    await render({ input, out: join(root, "asset.mp4"), rawFrames: raw, remotionEntry: true, renderer: "cpu" });
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(80 * 48 * 4);
    const offset = (80 * 24 + 40) * 4;
    expect([...bytes.subarray(offset, offset + 4)]).toEqual([0, 255, 0, 255]);
  });
}, 25000);
