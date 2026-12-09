import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as native from "rendrix";
import { selectRoot } from "../packages/rendrix/src/compositions";
import { withRemotionRoot } from "../packages/rendrix/src/remotion-entry";
import { makeDurationScene } from "./fixtures/remotion-scope/duration-scene";
import { referenceFrame, remotion } from "./reference-remotion-ssr";

const config = { width: 64, height: 32, fps: 12, durationInFrames: 32 };
const durationScene = import.meta.resolve("./fixtures/remotion-scope/duration-scene.tsx");
const markers = (markup: string) => Array.from(markup.matchAll(/data-clock="([^"]*)"/g), m => m[1]);

test("scoped video config matches the pinned Remotion clip duration through nested and retimed sequences", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-config-"));
  try {
    const entry = join(dir, "entry.jsx");
    await Bun.write(entry, `
      import * as r from "remotion";
      import { makeDurationScene } from ${JSON.stringify(fileURLToPath(durationScene))};
      const Scene = makeDurationScene(r);
      r.registerRoot(() => <r.Composition id="ClipConfig" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    const Ref = makeDurationScene(remotion);
    await withRemotionRoot(entry, async root => {
      const { component, props, info } = await selectRoot(root, "ClipConfig", {});
      expect(info.durationInFrames).toBe(32);
      for (let frame = 0; frame < config.durationInFrames; frame++) {
        expect(markers(native.frameHtml(component, config, frame, props)), `frame ${frame}`)
          .toEqual(markers(referenceFrame(Ref, config, frame)));
      }
      expect(markers(native.frameHtml(component, config, 1, props))).toContain("defaultNested:0:32:40x18:12");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("native Rendrix hook still reports the full composition duration", () => {
  const Probe = () => <i data-clock={native.useVideoConfig().durationInFrames}/>;
  expect(markers(native.frameHtml(() => <native.Sequence durationInFrames={3}><Probe/></native.Sequence>,
    config, 1))).toEqual(["32"]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("an exit cue using scoped duration hits the last visible clip frame in the exported MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-duration-pixels-"));
  try {
    const entry = join(dir, "entry.jsx"), output = join(dir, "cue.mp4");
    await Bun.write(entry, `
      import {AbsoluteFill,Composition,Sequence,registerRoot,useCurrentFrame,useVideoConfig} from "remotion";
      function Cue() {
        const frame=useCurrentFrame(), {durationInFrames}=useVideoConfig();
        return <AbsoluteFill style={{background:frame === durationInFrames - 1 ? "red" : "blue"}}/>;
      }
      function Scene() {
        return <AbsoluteFill style={{background:"black"}}>
          <Sequence from={2} durationInFrames={4}><Cue/></Sequence>
        </AbsoluteFill>;
      }
      registerRoot(()=><Composition id="Cue" width={32} height={16} fps={12} durationInFrames={8} component={Scene}/>);
    `);
    function run(args: string[]) {
      const r = Bun.spawnSync(args);
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout;
    }
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", entry, "Cue", output,
      "--renderer", "cpu", "--remotion-entry"]);
    const rgb = run([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", output,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(rgb.length).toBe(8 * 32 * 16 * 3);
    const color = (f: number) => {
      const i = ((f * 16 + 8) * 32 + 16) * 3;
      return rgb[i]! > 170 ? "red" : rgb[i + 2]! > 170 ? "blue" : "black";
    };
    expect(Array.from({ length: 8 }, (_, f) => color(f)))
      .toEqual(["black", "black", "blue", "blue", "blue", "red", "black", "black"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
