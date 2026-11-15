import { test, expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { render } from "../packages/rendrix/src/render";

// These validation errors must be detected before opening the native engine.
test("duration override validates positive safe frame counts", async () => {
  const input = resolve("examples/intro.tsx");
  await expect(render({ input, out: "invalid.mp4", durationInFrames: 0 })).rejects.toThrow("positive integer");
  await expect(render({ input, out: "invalid.mp4", durationInFrames: 1.5 })).rejects.toThrow("positive integer");
});

// Native integration is opted into by setting RENDRIX_ENGINE to a CPU binary.
test.skipIf(!process.env.RENDRIX_ENGINE)("defaults to CPU, supports duration override and preserves output on cancellation", async () => {
  // TSX fixture must inherit the workspace React package through node_modules.
  await mkdir(resolve("artifacts"), {recursive:true});
  const directory = await mkdtemp(join(resolve("artifacts"), "cpu-stability-"));
  const input = join(directory, "video.tsx");
  const output = join(directory, "final.mp4");
  try {
    await Bun.write(input, `import {useCurrentFrame,useVideoConfig} from "rendrix";
      export const config={width:80,height:60,fps:30,durationInFrames:1};
      export default function Scene(){return <div style={{background:"#234567",height:60}}>{useCurrentFrame()} of {useVideoConfig().durationInFrames}</div>}`);
    const initial = await render({ input, out:output, durationInFrames:3, overwrite:false });
    expect(initial.backend).toBe("cpu");
    expect(initial.frames).toBe(3);
    expect(initial.probe.streams[0].nb_read_frames).toBe("3");
    const fingerprint = new Bun.CryptoHasher("sha256").update(await Bun.file(output).arrayBuffer()).digest("hex");
    for (let iteration = 0; iteration < 3; iteration++) {
      const abort = new AbortController();
      await expect(render({ input, out:output, durationInFrames:300,
        signal:abort.signal, onProgress(progress) {
          if(progress.completedFrames === 1) abort.abort(new Error("expected cancellation"));
        },
      })).rejects.toThrow("expected cancellation");
    }
    expect(new Bun.CryptoHasher("sha256").update(await Bun.file(output).arrayBuffer()).digest("hex")).toBe(fingerprint);
    const staging = await Array.fromAsync(new Bun.Glob("*.partial.*").scan(directory));
    expect(staging).toEqual([]);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
}, 90_000);
