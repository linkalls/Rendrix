import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Composition, frameHtml } from "../packages/rendrix/src/index";
import { discoverRoot, selectRoot } from "../packages/rendrix/src/compositions";
import { listCompositions, render, selectComposition } from "../packages/rendrix/src/render";
import { root } from "./composition-fixture";

const file = fileURLToPath(new URL("./composition-fixture.tsx", import.meta.url));
test("lists two named compositions without evaluating scene or sharing catalog state", async () => {
  const [a,b] = await Promise.all([listCompositions(file), listCompositions(file)]);
  expect(a).toEqual(b);
  expect(await selectComposition({ input: file, id: "Detail" })).toEqual(a[1]);
  await expect(selectComposition({ input: file, id: "Detail", publicDir: "." }))
    .rejects.toThrow("publicDir requires Remotion entry mode");
  expect(a.map(({id,folder}) => [id,folder])).toEqual([["Intro",[]],["Detail",["Examples","Nested"]]]);
  for (const entries of [discoverRoot(root), discoverRoot(root)]) expect(entries.size).toBe(2);
  await expect(selectRoot(root, undefined, {})).rejects.toThrow("Choose a composition");
  await expect(selectRoot(root, "Missing", {})).rejects.toThrow("Unknown composition");
  const defaultEntry = await selectRoot(root,"Detail",undefined);
  const override = await selectRoot(root,"Detail",{phrase:"override"});
  const { width,height,fps,durationInFrames } = defaultEntry.info;
  const config = {width,height,fps,durationInFrames};
  expect(frameHtml(defaultEntry.component,config,1,defaultEntry.props)).toContain("default detail");
  expect(frameHtml(override.component,config,2,override.props)).toContain("override — 2");
});
test("duplicate composition IDs fail and the catalog never runs a scene", () => {
  const Scene = () => { throw new Error("this scene must not run while listing"); };
  const item = <Composition id="A" component={Scene} width={96} height={64} fps={25} durationInFrames={1} />;
  expect(discoverRoot(() => item).size).toBe(1);
  expect(() => discoverRoot(() => <>{item}{item}</>)).toThrow("Duplicate composition id: A");
});
if (process.env.RENDRIX_ENGINE) test("selected input props actually affect CPU-rendered pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-composition-"));
  try {
    const out=join(dir,"result.mp4"), raw=join(dir,"frames.rgba");
    await render({input:file, composition:"Detail", inputProps:{phrase:"override"}, out, rawFrames:raw, frames:1, renderer:"cpu"});
    const pixel=(await readFile(raw)).subarray(4*(96*63+95), 4*(96*63+96));
    expect(Array.from(pixel)).toEqual([255,0,0,255]);
    expect((await readFile(out)).subarray(4,8).toString()).toBe("ftyp");
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 25000);
