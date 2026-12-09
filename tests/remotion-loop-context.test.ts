import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createElement as h, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as native from "rendrix";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

type Scope = Pick<typeof native, "Loop" | "Sequence" | "Freeze" | "useCurrentFrame">;
const config = { width: 64, height: 48, fps: 12, durationInFrames: 12 };
const refRequire = createRequire(import.meta.url);

// Use the pinned package's actual CJS runtime for SSR with an explicit timeline.
// This is a test oracle only; the Rendrix façade does not import these internals.
const remotion = refRequire("remotion");
const { VideoContext } = refRequire(join(dirname(refRequire.resolve("remotion")), "use-video.js"));

const makeScene = ({ Loop, Sequence, Freeze, useCurrentFrame }: Scope) => {
  function Probe({ name }: { name: string }) {
    const frame = useCurrentFrame(), loop = Loop.useLoop();
    return h("div", { "data-clock": `${name}:${frame}:${loop ? `${loop.iteration}/${loop.durationInFrames}` : "-"}` });
  }
  return function Scene() {
    return h(Fragment, null, h(Probe, { name: "outside" }),
      h(Sequence, { from: 1, durationInFrames: 10, layout: "none" },
        h(Loop, { times: 3, durationInFrames: 3, layout: "none" },
          h(Probe, { name: "outer" }),
          h(Freeze, { frame: 0 }, h(Probe, { name: "frozen" })),
          h(Sequence, { loop: true, trimBefore: 1, durationInFrames: 2, layout: "none" },
            h(Probe, { name: "sequence" })),
          h(Loop, { durationInFrames: 1, times: 2, layout: "none" },
            h(Probe, { name: "inner" })))));
  };
};

function referenceFrame(Scene: ReturnType<typeof makeScene>, frame: number) {
  const i = remotion.Internals;
  const time = { frame: { Test: frame }, isPlaying: () => false, isInsideFreeze: false, audioAndVideoTags: { current: [] } };
  const environment = { isStudio: false, isRendering: true, isClientSideRendering: false, isPlayer: false, isReadOnlyStudio: false };
  return renderToStaticMarkup(h(i.RemotionEnvironmentContext.Provider, { value: environment },
    h(i.CanUseRemotionHooksProvider, null, h(VideoContext.Provider,
      { value: { ...config, id: "Test", defaultProps: {}, props: {}, component: Scene } },
      h(i.TimelineContext.Provider, { value: time }, h(i.AbsoluteTimeContext.Provider, { value: time }, h(Scene)))))));
}
const markers = (html: string) => [...html.matchAll(/data-clock="([^"]*)"/g)].map(match => match[1]);

test("nearest Loop or looping Sequence iteration matches pinned Remotion on nested timelines", () => {
  const Reference = makeScene(remotion), Rendrix = makeScene(native);
  for (let i = 0; i < config.durationInFrames; i++) {
    expect(markers(native.frameHtml(Rendrix, config, i))).toEqual(markers(referenceFrame(Reference, i)));
  }
  expect(markers(native.frameHtml(Rendrix, config, 6))).toEqual([
    "outside:6:-", "outer:2:1/3", "frozen:0:1/3", "sequence:1:1/2",
  ]);
  expect(markers(native.frameHtml(Rendrix, config, 11))).toEqual(["outside:11:-"]);
});

test("Loop wrapper props are scoped to an actual container and unsupported rates are not silently discarded", async () => {
  const render = (props: Partial<Parameters<Scope["Loop"]>[0]>) =>
    native.frameHtml(() => h(native.Loop, { durationInFrames: 3, ...props }, "loop"), config, 0);
  expect(render({ className: "loop-wrap", style: { left: 12 } })).toContain('class="loop-wrap"');
  expect(render({ className: "loop-wrap", style: { left: 12 } })).toContain("left:12px");
  expect(() => render({ className: "ignored", layout: "none" })).toThrow('require layout="absolute-fill"');
  expect(() => render({ style: {}, layout: "none" })).toThrow('require layout="absolute-fill"');
  expect(() => render({ playbackRate: 2 })).toThrow("playbackRate other than 1");
  const dir = await mkdtemp(join(tmpdir(), "rendrix-loop-preflight-"));
  try {
    const file = join(dir, "scene.tsx");
    await Bun.write(file, 'import * as R from "remotion"; const a = <R.Loop durationInFrames={2} playbackRate={2} layout="none" style={{}} />;');
    expect((await checkCompatibility(file)).issues.map(issue => issue.api)).toEqual([
      "remotion:Loop.playbackRate", "remotion:Loop.style",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("styled Loop wrapper and iteration-dependent palette reach native MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-loop-pixels-"));
  try {
    const input = join(dir, "entry.jsx"), output = join(dir, "loop.mp4"), raw = join(dir, "frames.rgba");
    await Bun.write(input, `
      import { AbsoluteFill, Composition, Loop, registerRoot } from "remotion";
      function Mark() {
        const current = Loop.useLoop();
        return <div style={{width:12,height:12,background:current.iteration === 0 ? "#ff0000" : "#00ff00"}}/>;
      }
      function Scene() {
        return <AbsoluteFill style={{background:"black"}}>
          <style>{".loop-marker { top: 7px !important }"}</style>
          <Loop durationInFrames={2} times={2} className="loop-marker" style={{left:16}}>
            <Mark/>
          </Loop>
        </AbsoluteFill>
      }
      registerRoot(() => <Composition id="Test" component={Scene} fps={12} width={40} height={24} durationInFrames={5}/>);
    `);
    const run = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Test", output,
      "--renderer", "cpu", "--raw-frames", raw, "--remotion-entry"]);
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    const pixels = await readFile(raw);
    expect(pixels.length).toBe(5 * 40 * 24 * 4);
    const point = (frame: number, x: number, y: number) => [...pixels.subarray(((frame * 24 + y) * 40 + x) * 4,
      ((frame * 24 + y) * 40 + x) * 4 + 4)];
    const R = [255,0,0,255], G = [0,255,0,255], K = [0,0,0,255];
    expect([0,1,2,3,4].map(frame => point(frame,20,12))).toEqual([R,R,G,G,K]);
    expect(point(0,20,2)).toEqual(K); // class added a vertical offset.
    expect(point(0,3,12)).toEqual(K); // inline style added a horizontal offset.
    const ffprobe = Bun.spawnSync([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-count_frames",
      "-show_entries","stream=codec_name,nb_read_frames","-of","json",output]);
    expect(ffprobe.exitCode).toBe(0);
    expect(JSON.parse(ffprobe.stdout.toString()).streams).toEqual([{ codec_name: "h264", nb_read_frames: "5" }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
