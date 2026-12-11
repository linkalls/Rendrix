import {expect, test} from "bun:test";
import {mkdtemp, readdir, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {render} from "../packages/rendrix/src/render";

test.skipIf(!process.env.RENDRIX_ENGINE)("one-frame lookahead preserves sparse pixels and failed outputs, and does not reorder callbacks", async () => {
  const dir = await mkdtemp(join(tmpdir(),"rendrix-lookahead-"));
  const saved = process.env.RENDRIX_FRAME_LOOKAHEAD;
  try {
    const input = join(dir,"entry.jsx");
    await Bun.write(input,`
import React from "react";
import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
function Scene({failAt}) {
  const frame = useCurrentFrame();
  if (frame===failAt) throw new Error("deliberate draft failure");
  return <AbsoluteFill style={{backgroundColor:"rgb("+(16*frame+1)+",0,0)"}} />;
}
registerRoot(()=> <Composition id="Colors" width={64} height={48} fps={12} durationInFrames={12}
  component={Scene} defaultProps={{failAt:-1}}/>);
`);
    const frameRanges = [{startFrame:1,endFrame:3},{startFrame:8,endFrame:10}];
    const common = {input,composition:"Colors",remotionEntry:true,renderer:"cpu",muted:true,frameRanges} as const;
    const previous = join(dir,"off.mp4"), referenceRaw = join(dir,"off.rgba");
    process.env.RENDRIX_FRAME_LOOKAHEAD = "0";
    const baseline = await render({...common,out:previous,rawFrames:referenceRaw});
    expect(baseline.lookahead_frames).toBeUndefined();
    const out = join(dir,"on.mp4"), rawFrames = join(dir,"on.rgba");
    process.env.RENDRIX_FRAME_LOOKAHEAD = "1";
    const result = await render({...common,out,rawFrames});
    expect(result.lookahead_frames).toBe(3);
    expect(result.frames).toBe(4);
    const raw = await Bun.file(rawFrames).bytes();
    expect(raw).toEqual(await Bun.file(referenceRaw).bytes());
    expect([0,1,2,3].map(i=>raw[i*64*48*4])).toEqual([17,33,129,145]);
    const original = await Bun.file(out).bytes();
    expect(original).toEqual(await Bun.file(previous).bytes());
    await expect(render({...common,out,inputProps:{failAt:8},rawFrames})).rejects.toThrow("deliberate draft failure");
    expect(await Bun.file(out).bytes()).toEqual(original);
    expect(await Bun.file(rawFrames).bytes()).toEqual(raw);
    expect((await readdir(dir)).some(name=>name.includes("partial"))).toBe(false);
    const progress: number[] = [];
    const ordered = await render({...common,out:join(dir,"progress.mp4"),
      onProgress: report=>progress.push(report.compositionFrame)});
    expect(ordered.lookahead_frames).toBeUndefined();
    expect(progress).toEqual([1,2,8,9]);
    console.log("Frame lookahead: four sparse frames bit-identical, failed draft preserved outputs");
  } finally {
    if (saved===undefined) delete process.env.RENDRIX_FRAME_LOOKAHEAD;
    else process.env.RENDRIX_FRAME_LOOKAHEAD=saved;
    await rm(dir,{recursive:true,force:true});
  }
},30_000);
