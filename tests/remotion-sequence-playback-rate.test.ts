import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, Fragment } from "react";
import * as native from "rendrix";
import { referenceFrame, remotion } from "./reference-remotion-ssr";

const config = { width: 64, height: 32, fps: 12, durationInFrames: 32 };
type Scope = Pick<typeof native, "Loop" | "Sequence" | "useCurrentFrame" | "useVideoConfig">;
function makeScene({ Loop, Sequence, useCurrentFrame, useVideoConfig }: Scope) {
  function Mark({ name }: { name: string }) {
    const frame = useCurrentFrame(), { fps } = useVideoConfig();
    const loop = Loop.useLoop();
    return h("span", { "data-rate-frame": `${name}:${frame.toFixed(6)}:${fps}:${loop?.iteration ?? "-"}` });
  }
  return () => h(Fragment, null,
    h(Mark, { name: "root" }),
    h(Sequence, { layout: "none", from: 2, durationInFrames: 5, trimBefore: 3, playbackRate: .5 },
      h(Mark, { name: "slow" }),
      h(Sequence, { layout: "none", from: 4, durationInFrames: 5, playbackRate: 2 },
        h(Mark, { name: "nested" })),
      h(Sequence, { layout: "none", from: 4, durationInFrames: 2 }, h(Mark, { name: "unit" }))),
    h(Sequence, { layout: "none", from: 1, durationInFrames: 5, trimBefore: 2, playbackRate: 1.5, loop: true },
      h(Mark, { name: "loop" })),
    h(Sequence, { layout: "none", from: 5, durationInFrames: 8, trimBefore: 4, playbackRate: 1.25, freeze: 7 },
      h(Mark, { name: "frozen" })),
    h(Sequence, { layout: "none", from: -2, durationInFrames: 4, playbackRate: .75 },
      h(Mark, { name: "negative" })));
}
const markers = (html: string) => Array.from(html.matchAll(/data-rate-frame="([^"]*)"/g), m => m[1]);

test("visual Sequence speeds match Remotion on fractional, trimmed, nested and looping clocks", () => {
  const actual = makeScene(native), expected = makeScene(remotion);
  for (let frame = 0; frame < config.durationInFrames; frame++) {
    expect(markers(native.frameHtml(actual, config, frame))).toEqual(markers(referenceFrame(expected, config, frame)));
  }
});

test("A/V inside a retimed Sequence fails explicitly while sibling audio remains on the original clock", () => {
  const make = (Component: typeof native.VideoClip | typeof native.AudioClip) => () =>
    h(native.Sequence, { playbackRate: .5 }, h(native.Sequence, null,
      h(Component, { src: "/unused.fixture", durationInFrames: 8 })));
  expect(() => native.frameHtml(make(native.VideoClip), config, 1)).toThrow("playbackRate on the video clip");
  expect(() => native.frameData(make(native.AudioClip), config, 1)).toThrow("playbackRate on the audio clip");
  const scene = () => h(Fragment, null, h(native.Sequence, { playbackRate: .5 }, "visual"),
    h(native.AudioClip, { src: "/unused.fixture", durationInFrames: 8 }));
  expect(native.frameData(scene, config, 3).audio.map(a => a.frame)).toEqual([3]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("fractional visual frames move a native MP4 marker at half speed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-sequence-rate-"));
  try {
    const input = join(dir, "entry.jsx"), output = join(dir, "sequence.mp4");
    await Bun.write(input, `
      import { Composition, AbsoluteFill, Sequence, useCurrentFrame, registerRoot } from "remotion";
      function Cursor() {
        const t = useCurrentFrame();
        return <div style={{position:"absolute",width:4,height:16,top:6,left:4 + 8*t,background:"red"}}/>;
      }
      const Scene = () => <AbsoluteFill style={{background:"black"}}>
        <Sequence from={1} durationInFrames={3} trimBefore={1} playbackRate={0.5}><Cursor /></Sequence>
      </AbsoluteFill>;
      registerRoot(() => <Composition id="Rate" component={Scene} width={64} height={32} fps={12} durationInFrames={8} />);
    `);
    function run(cmd: string[]) {
      const p = Bun.spawnSync(cmd);
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      return p.stdout;
    }
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Rate", output, "--renderer", "cpu", "--remotion-entry"]);
    const bytes = run([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v","error","-i",output,
      "-pix_fmt","rgb24","-threads","1","-f","rawvideo","-"]);
    expect(bytes.length).toBe(8 * 64 * 32 * 3);
    const red = (f: number,x: number) => {
      const i = ((f * 32 + 12) * 64 + x) * 3;
      return bytes[i]! > 160 && bytes[i+1]! < 90 && bytes[i+2]! < 90;
    };
    expect(Array.from({ length: 8 }, (_, frame) =>
      [14,18,22,26,30,34].find(x => red(frame,x)) ?? -1)).toEqual([-1,14,18,22,26,30,34,-1]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
