import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions, render } from "../packages/rendrix/src/render";

const fixture = (name: string) => fileURLToPath(new URL("./fixtures/remotion-scope/" + name + ".jsx", import.meta.url));
const remotionEntry = true;
test("scoped Remotion entries list concurrently and repeat without leaking registration", async () => {
  const a = fixture("entry"), b = fixture("other");
  const names = async (file: string) => (await listCompositions(file, {remotionEntry})).map(x => [x.id,x.folder]);
  expect(await Promise.all([names(a),names(b),names(a)])).toEqual([
    [["Intro",["Examples"]]], [["Other",[]]], [["Intro",["Examples"]]],
  ]);
});
test("scoped Remotion mode identifies duplicate, absent, and unsupported registration", async () => {
  const load = (name: string) => listCompositions(fixture(name), {remotionEntry});
  await expect(load("twice")).rejects.toThrow("registerRoot more than once");
  await expect(load("missing")).rejects.toThrow("did not call registerRoot");
  await expect(load("unsupported")).rejects.toThrow(/delayRender/);
});
if (process.env.RENDRIX_ENGINE) test("unmodified Remotion-style entry renders CPU pixels and timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-remotion-test-"));
  try {
    const out=join(dir,"remotion.mp4"), raw=join(dir,"frames.rgba");
    await render({input:fixture("entry"), remotionEntry, composition:"Intro", inputProps:{color:"#ff0000"}, out, rawFrames:raw, frames:2, renderer:"cpu"});
    const bytes = await readFile(raw), n = 96*64*4;
    expect(bytes.length).toBe(n*2);
    expect([...bytes.subarray(n-4,n)]).toEqual([255,0,0,255]);
    expect([...bytes.subarray(2*n-4,2*n)]).toEqual([0,0,255,255]);
    expect((await readFile(out)).subarray(4,8).toString()).toBe("ftyp");
  } finally { await rm(dir,{recursive:true,force:true}); }
}, 25000);
