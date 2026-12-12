import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, listCompositions, render, renderFrames, renderMedia, renderStill, selectComposition } from "../packages/rendrix/src/render";
import { withPreviewServer } from "rendrix/player";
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

const bundledGif = Buffer.from("R0lGODlhUAAoAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAAUAAoAAAIewABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkxgDqFzJMgDKji1jvuQYs+XMjTVZ3tSYc+XOjD1V/kwZdOjFoC6NVkSqdGnRphOZQp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTqhUZEAAh+QQJFAAAACwEAAoAHQALAIEAAAAA/wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgAh+QQNDwAAACwoAAoACwALAIEAAAAAAP8AAAAAAAAIFQADCBxIsKDBgwgTKlzIsKHDhwECAgAh+QQFGQAAACwoAAoAHQALAIEAAAD//wAAAAAAAAAIOQABCBxIsODAAAgTKgxgsGHBhRAdSgQAceFEhxUVXmyYMeFGgx0RfnwYciTBkAxNCkSpcmXJligDAgA7", "base64");
const bundledApng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAYAAABpYH0BAAAACGFjVEwAAAAEAAAAAHzNZtAAAAAaZmNUTAAAAAAAAABQAAAAKAAAAAAAAAAAAAEACgAALWBOWwAAAExJREFUeJzt0DEKwDAMBEHF//+z0tuVOUgwnikFB2KrAAAAvvbMh67qjfGyv834+4HTCRgSMCRgSMCQgCEBQwKGBAwJCAAAAAAA3OAF2VsCFtJwpOEAAAAaZmNUTAAAAAEAAAAdAAAACwAAAAQAAAAKAAEABQEBJGHmWQAAACZmZEFUAAAAAnicY2SgFvjP8J9YpUxUs5QEMGrpqKWjlo5aihUAAKtjAhQeKEvGAAAAGmZjVEwAAAADAAAACwAAAAsAAAAoAAAACgADABQCAYfm0V0AAAAcZmRBVAAAAAR4nGNkYPj/n4FIwESswlHFg1QxAOqKAhTP/5IuAAAAGmZjVEwAAAAFAAAALwAAAAsAAAAWAAAACgABAAQAAPwLGs8AAAAxZmRBVAAAAAZ4nGNkGGTg/3+G/8SqZaKlQ2gNRh0/UGDU8QMFRh0/UGDU8QMFhrTjAfIYAxPCpdbiAAAAAElFTkSuQmCC", "base64");
const font = fileURLToPath(new URL("../assets/Roboto.ttf", import.meta.url));

async function builtAssets(use: (input: string, root: string) => Promise<void>, unicode: boolean) {
  const root = await mkdtemp(join(tmpdir(), "rendrix-bundled-"));
  try {
    const paths = unicode
      ? ["緑の絵 #%.png", "同じ緑 🟢.png", "短い🎞️ #%.gif", "透過 ❤.apng", "字幕 #%.ttf", "背景 緑.png"]
      : ["green.png", "same-green.png", "short.gif", "transparent.apng", "title.ttf", "background.png"];
    const [a,b,gif,apng,typeface,bg] = paths;
    await Promise.all([
      writeFile(join(root,a!), green), writeFile(join(root,b!), green), writeFile(join(root,gif!), bundledGif),
      writeFile(join(root,apng!), bundledApng), copyFile(font, join(root,typeface!)), writeFile(join(root,bg!), green),
      writeFile(join(root, "scene.css"), `.bg {width:20px;height:20px;background-image:url("./${bg}");background-size:20px 20px}`),
    ]);
    const input = join(root, "entry.jsx");
    const imports = ["a","b","gif","apng","typeface"].map((name,i) =>
      `import ${name} from ${JSON.stringify("./" + paths[i])};`).join("\n");
    await writeFile(input, imports + `
import {readFileSync} from "node:fs";
import {Composition,AbsoluteFill,Img,AnimatedImage,registerRoot} from "remotion";
import {Gif,getGifDurationInSeconds} from "@remotion/gif";
import {loadFont} from "@remotion/fonts";
import "./scene.css";
for (const asset of [a,b]) {
  if (!readFileSync(new URL(asset)).subarray(1,4).equals(Buffer.from("PNG"))) {
    throw Error("Bundled asset alias does not point to a real PNG");
  }
}
if (a!==b) throw Error("Identical bundled assets should share the temporary file");
if (readFileSync(new URL(apng)).toString("ascii",12,16)!=="IHDR" || await getGifDurationInSeconds(gif)!==.7) {
  throw Error("Bundled animation formats did not resolve");
}
await loadFont({family:"Bundled Test",url:typeface});
function Scene(){
  return <AbsoluteFill style={{background:"#fff"}}>
    <div style={{position:"absolute",top:0,left:0}}><Img src={a} width={20} height={20}/></div>
    <div className="bg" style={{position:"absolute",top:0,left:24}} />
    <div style={{position:"absolute",top:0,left:48}}><Gif src={gif} width={80} height={40}/></div>
    <div style={{position:"absolute",top:0,left:132}}><AnimatedImage src={apng} width={80} height={40}/></div>
    <div style={{position:"absolute",top:42,left:0,fontFamily:'"Bundled Test",monospace',fontSize:20,color:"#000"}}>Title</div>
  </AbsoluteFill>;
}
registerRoot(()=><Composition id="Bundled" component={Scene} width={212} height={72} fps={20} durationInFrames={1}/>);
`);
    await use(input, root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("scoped bundler uses real file URLs for Japanese, emoji and URL punctuation in file imports", async () => {
  await builtAssets(async input => {
    expect((await listCompositions(input, { remotionEntry: true })).map(x=>x.id)).toEqual(["Bundled"]);
  }, true);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("Unicode PNG, CSS URL, GIF, APNG and font imports match ASCII assets in CPU output", async () => {
  const image = async (unicode: boolean) => {
    let pixels = Buffer.alloc(0);
    await builtAssets(async (input, root) => {
      const raw = join(root, "render.rgba");
      await render({ input, remotionEntry: true, renderer: "cpu", out: join(root, "render.mp4"), rawFrames: raw });
      pixels = await readFile(raw);
    }, unicode);
    return pixels;
  };
  const unicode = await image(true), ascii = await image(false);
  expect(unicode.length).toBe(212 * 72 * 4);
  expect(unicode.equals(ascii)).toBe(true);
  for (const [x,y,r,g,b] of [[6,6,0,255,0],[30,6,0,255,0],[57,15,255,0,0],[141,15,255,0,0]]) {
    const off = (y! * 212 + x!) * 4;
    expect([...unicode.subarray(off, off + 4)]).toEqual([r,g,b,255]);
  }
  expect(unicode.subarray(42 * 212 * 4).some((value,i) => i%4===0 && value<40)).toBe(true);
},30_000);

const remote = "https://rendrix-test.invalid/logo.png?rev=2";
const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAGCAIAAABrW6giAAAAEElEQVR4nGP4z8AARwyUcgC8uxfpKCcwxAAAAABJRU5ErkJggg==", "base64");

async function mappedProjects(use: (paths: { dir: string; input: string; redMap: string; greenMap: string; emptyMap: string }) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-asset-maps-"));
  try {
    const input = join(dir, "scene.jsx");
    const redMap = join(dir, "red", "assets.json");
    const greenMap = join(dir, "green", "assets.json");
    const emptyMap = join(dir, "not-mapped.json");
    for (const [folder, image] of [["red", red], ["green", green]] as const) {
      const store = join(dir, folder);
      await mkdir(store);
      await writeFile(join(store, "素材 #%.png"), image);
      await writeFile(join(store, "assets.json"), JSON.stringify({ [remote]: "素材 #%.png" }));
    }
    await writeFile(emptyMap, "{}");
    await writeFile(input, `
      import { Composition, Img, registerRoot } from "remotion";
      import { getImageDimensions } from "@remotion/media-utils";
      const src = ${JSON.stringify(remote)};
      function Scene() { return <Img src={src} width={48} height={32} />; }
      registerRoot(() => <Composition id="Mapped" component={Scene} width={64} height={32}
        durationInFrames={2} fps={10}
        calculateMetadata={async () => {
          const {width} = await getImageDimensions(src);
          return {width: width * 16};
        }} />);
    `);
    await use({ dir, input, redMap, greenMap, emptyMap });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("two programmatic composition lookups resolve the same URL with different manifests", async () => {
  await mappedProjects(async ({ input, redMap, greenMap, emptyMap }) => {
    const [selected, all] = await Promise.all([
      selectComposition({ input, id: "Mapped", remotionEntry: true, assetMapFile: redMap }),
      getCompositions({ input, remotionEntry: true, assetMapFile: greenMap }),
    ]);
    expect(selected).toMatchObject({ id: "Mapped", width: 64 });
    expect(all).toMatchObject([{ id: "Mapped", width: 32 }]);
    expect(await listCompositions(input, { remotionEntry: true, assetMapFile: greenMap }))
      .toMatchObject([{ id: "Mapped", width: 32 }]);
    await expect(selectComposition({ input, id: "Mapped", remotionEntry: true, assetMapFile: emptyMap }))
      .rejects.toThrow("requires a local mapping");
    await expect(listCompositions(input, { assetMapFile: redMap }))
      .rejects.toThrow("assetMapFile requires Remotion entry mode");
    await expect(listCompositions(input, { remotionEntry: true, assetMapFile: "" }))
      .rejects.toThrow("requires a nonempty local manifest path");
  });
});

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
test("CLI asset map overrides, rather than merges with, its process fallback", async () => {
  await mappedProjects(async ({ dir, input, redMap, greenMap, emptyMap }) => {
    const execute = (...args: string[]) => Bun.spawnSync([process.execPath, cli, "compositions", input, ...args],
      { cwd: dir, env: { ...process.env, RENDRIX_ASSET_MAP: redMap } });
    for (const [args, width] of [[[], 64], [["--asset-map", greenMap], 32]] as const) {
      const result = execute("--remotion-entry", ...args);
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      expect(JSON.parse(result.stdout.toString())).toMatchObject([{ id: "Mapped", width }]);
    }
    const blocked = execute("--remotion-entry", "--asset-map", emptyMap);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.stderr.toString()).toContain("requires a local mapping");
    const notScoped = execute("--asset-map", redMap);
    expect(notScoped.exitCode).toBe(1);
    expect(notScoped.stderr.toString()).toContain("--asset-map requires a Remotion entry");
  });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("per-job asset maps match native still, sequence, preview and video pixels", async () => {
  await mappedProjects(async ({ dir, input, redMap, greenMap }) => {
    const options = { input, renderer: "cpu", composition: { id: "Mapped" } } as const;
    const pixel = async (buffer: Uint8Array, ext: "png" | "mp4") => {
      const file = join(dir, "decode." + ext);
      await Bun.write(file, Uint8Array.from(buffer));
      const extract = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", file,
        "-map", "0:v:0", "-an", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
      if (extract.exitCode !== 0) throw new Error(extract.stderr.toString());
      return [...extract.stdout.subarray(0, 3)];
    };

    const [stillRed, stillGreen] = await Promise.all([
      renderStill({ ...options, assetMapFile: redMap, imageFormat: "png" }),
      renderStill({ ...options, assetMapFile: greenMap, imageFormat: "png" }),
    ]);
    const redPng = stillRed.buffer, greenPng = stillGreen.buffer;
    if (!redPng || !greenPng) throw new Error("Expected native PNG buffers");
    expect(await pixel(redPng, "png")).toEqual([255, 0, 0]);
    expect(await pixel(greenPng, "png")).toEqual([0, 255, 0]);
    await withPreviewServer({ input, renderer: "cpu", assetMapFile: redMap, remotionEntry: true, transparent: true }, async ({ url }) => {
      const response = await fetch(new URL("frame/0", url));
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).equals(redPng)).toBe(true);
    });
    let rendered = 0;
    await renderFrames({ ...options, assetMapFile: greenMap, outputDir: null, frameRange: 0, imageFormat: "png",
      onFrameBuffer(buffer, frame) { expect(frame).toBe(0); expect(buffer.equals(greenPng)).toBe(true); rendered++; } });
    expect(rendered).toBe(1);
    const result = Bun.spawnSync([process.execPath, cli, "still", input, "Mapped", "--remotion-entry",
      "--renderer", "cpu", "--asset-map", redMap], { cwd: dir, env: { ...process.env,
        RENDRIX_ENGINE: resolve(process.env.RENDRIX_ENGINE!), RENDRIX_ASSET_MAP: greenMap } });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(await pixel(await readFile(join(dir, "out", "Mapped.png")), "png")).toEqual([255, 0, 0]);
    const video = await renderMedia({ ...options, assetMapFile: greenMap, codec: "h264", muted: true });
    const rgb = await pixel(video.buffer, "mp4");
    expect(rgb[1]).toBeGreaterThan(235);
    expect(rgb[0]).toBeLessThan(20);
    expect(rgb[2]).toBeLessThan(20);
  });
}, 30_000);
