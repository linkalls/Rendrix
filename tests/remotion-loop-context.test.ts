import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, Fragment } from "react";
import * as native from "rendrix";
import { referenceFrame, remotion } from "./reference-remotion-ssr";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { RemotionAudio } from "../packages/rendrix/src/remotion-audio";

type Scope = Pick<typeof native, "Loop" | "Sequence" | "Freeze" | "useCurrentFrame">;
const config = { width: 64, height: 48, fps: 12, durationInFrames: 12 };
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

const markers = (html: string) => [...html.matchAll(/data-clock="([^"]*)"/g)].map(match => match[1]);

test("nearest Loop or looping Sequence iteration matches pinned Remotion on nested timelines", () => {
  const Reference = makeScene(remotion), Rendrix = makeScene(native);
  for (let i = 0; i < config.durationInFrames; i++) {
    expect(markers(native.frameHtml(Rendrix, config, i))).toEqual(markers(referenceFrame(Reference, config, i)));
  }
  expect(markers(native.frameHtml(Rendrix, config, 6))).toEqual([
    "outside:6:-", "outer:2:1/3", "frozen:0:1/3", "sequence:1:1/2",
  ]);
  expect(markers(native.frameHtml(Rendrix, config, 11))).toEqual(["outside:11:-"]);
});

test("retimed Loop matches the pinned renderer's child budget and iteration index", () => {
  function scene({ Loop, Sequence, Freeze, useCurrentFrame }: Scope) {
    const Probe = ({ name }: { name: string }) => {
      const loop = Loop.useLoop(), f = useCurrentFrame();
      // The reference can differ at floating-point roundoff, not by a frame.
      return h("i", { "data-clock": `${name}:${Number(f.toFixed(9))}:${loop?.iteration}/${loop?.durationInFrames}` });
    };
    return () => h(Fragment, null,
      h(Sequence, { from: -1, playbackRate: .5, layout: "none" },
        h(Loop, { durationInFrames: 2, times: 3, layout: "none", playbackRate: 2 },
          h(Probe, { name: "fast" }),
          h(Loop, { durationInFrames: 3, times: 2, layout: "none", playbackRate: .5 },
            h(Probe, { name: "nested" })), h(Freeze, { frame: 3 }, h(Probe, { name: "frozen" })))),
      h(Sequence, { from: 1, trimBefore: 1, layout: "none" },
        h(Loop, { durationInFrames: 3, times: 2, layout: "none", playbackRate: .75 },
          h(Probe, { name: "slow" }))),
      h(Loop, { durationInFrames: 4, times: 3, layout: "none", playbackRate: 1.5 },
        h(Probe, { name: "fractional" })));
  }
  const Native = scene(native), Ref = scene(remotion);
  for (let i = 0; i < config.durationInFrames; i++) {
    expect(markers(native.frameHtml(Native, config, i))).toEqual(markers(referenceFrame(Ref, config, i)));
  }
  expect(markers(native.frameHtml(Native, config, 3))).toEqual([
    "fast:0:2/2", "nested:0:0/3", "frozen:3:2/2", "slow:2.25:0/3", "fractional:0.5:1/4",
  ]);
  expect(markers(native.frameHtml(Native, config, 11))).toEqual([]);
});

test("Loop rate grid agrees with pinned Remotion at 1512 nested frame positions", () => {
  const timeline = { ...config, durationInFrames: 24 };
  for (const playbackRate of [.3, .8, 1, 1.1, 1.25, 2.3, 3]) {
    for (const durationInFrames of [1, 3, 8]) for (const times of [1, 3, Infinity]) {
      const scene = ({ Loop, Sequence, useCurrentFrame }: Scope) => {
        const Probe = () => h("i", {
          "data-clock": `${Number(useCurrentFrame().toFixed(8))}:${Loop.useLoop()?.iteration}`,
        });
        return () => h(Sequence, { from: -1, playbackRate: .8 },
          h(Loop, { playbackRate, durationInFrames, times }, h(Probe)));
      };
      const Native = scene(native), Ref = scene(remotion);
      for (let f = 0; f < timeline.durationInFrames; f++) {
        expect(markers(native.frameHtml(Native, timeline, f)), `${playbackRate}×, ${durationInFrames}, ${times}, f${f}`)
          .toEqual(markers(referenceFrame(Ref, timeline, f)));
      }
    }
  }
});

test("retimed Loop preserves the reference's separate legacy audio volume clocks", () => {
  for (const [playbackRate, parentRate] of [[2,1], [.5,1], [2,.5]] as const) {
    for (const behavior of ["repeat", "extend"] as const) {
      const Native = () => h(native.Sequence, { from: 1, playbackRate: parentRate },
        h(native.Loop, { durationInFrames: 4, playbackRate, times: 3 },
          h(RemotionAudio, { src: "tone.wav", loopVolumeCurveBehavior: behavior, volume: f => f / 32 })));
      const RefProbe = () => h("i", {
        "data-clock": remotion.Internals.useFrameForVolumeProp(behavior) / 32,
      });
      const Ref = () => h(remotion.Sequence, { from: 1, playbackRate: parentRate },
        h(remotion.Loop, { durationInFrames: 4, playbackRate, times: 3 }, h(RefProbe)));
      for (let i = 0; i < config.durationInFrames; i++) {
        const [expected] = markers(referenceFrame(Ref, config, i));
        const [request] = native.frameData(Native, config, i).audio;
        if (expected === undefined) expect(request).toBeUndefined();
        else expect(request?.gain).toBeCloseTo(Number(expected), 10);
      }
    }
  }
  const unsafeCut = () => h(native.Loop, { durationInFrames: 4, playbackRate: 1.5 },
    h(native.AudioClip, { src: "tone.wav", durationInFrames: 6 }));
  expect(() => native.frameData(unsafeCut, config, 0)).toThrow("boundaries on whole output frames");
});

test("Loop wrapper props use a real container and invalid rates are rejected", async () => {
  const render = (props: Partial<Parameters<Scope["Loop"]>[0]>) =>
    native.frameHtml(() => h(native.Loop, { durationInFrames: 3, ...props }, "loop"), config, 0);
  expect(render({ className: "loop-wrap", style: { left: 12 } })).toContain('class="loop-wrap"');
  expect(render({ className: "loop-wrap", style: { left: 12 } })).toContain("left:12px");
  expect(() => render({ className: "ignored", layout: "none" })).toThrow('require layout="absolute-fill"');
  expect(() => render({ style: {}, layout: "none" })).toThrow('require layout="absolute-fill"');
  expect(render({ playbackRate: 2 })).toContain("loop");
  for (const playbackRate of [0, -.5, Infinity, NaN]) {
    expect(() => render({ playbackRate })).toThrow("Loop playbackRate must be positive and finite");
  }
  const dir = await mkdtemp(join(tmpdir(), "rendrix-loop-preflight-"));
  try {
    const file = join(dir, "scene.tsx");
    await Bun.write(file, 'import * as R from "remotion"; const a = <R.Loop durationInFrames={2} playbackRate={2} layout="none" style={{}} />; const b = <R.Loop playbackRate={0} />;');
    expect((await checkCompatibility(file)).issues.map(issue => issue.api)).toEqual([
      "remotion:Loop.style", "remotion:Loop.playbackRate",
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

test.skipIf(!process.env.RENDRIX_ENGINE)("retimed Loop restarts decoded video and PCM together and stops after times", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-loop-rate-"));
  try {
    const input = join(dir, "entry.jsx"), out = join(dir, "loop.mp4"), wave = join(dir, "loop.wav");
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    function run(args: string[], stdin?: Uint8Array) {
      const proc = Bun.spawnSync(args, stdin ? { stdin } : {});
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
      return proc.stdout;
    }
    const colors = [[255,0,0], [0,0,255], [0,255,0], [255,255,255]];
    const rgb = Uint8Array.from(colors.flatMap(color => Array.from({length: 32 * 16}, () => color).flat()));
    run([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x16",
      "-framerate", "25", "-i", "pipe:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "source.mp4")], rgb);
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=614:sample_rate=48000:duration=0.32",
      "-ac", "2", "-c:a", "pcm_s16le", join(dir, "source.wav")]);
    await Bun.write(input, `
      import {AbsoluteFill, Composition, Html5Audio, Loop, OffthreadVideo, Sequence, registerRoot, staticFile} from "remotion";
      const Scene=()=><AbsoluteFill style={{background:"black"}}>
        <Sequence from={1}><Loop durationInFrames={4} playbackRate={2} times={3}>
          <OffthreadVideo src={staticFile("source.mp4")} muted trimAfter={4} />
          <Html5Audio src={staticFile("source.wav")} trimAfter={4} preservePitch={false} />
        </Loop></Sequence>
      </AbsoluteFill>;
      registerRoot(()=><Composition id="Loop" component={Scene} fps={25} width={32} height={16} durationInFrames={8}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Loop", out,
      "--renderer", "cpu", "--remotion-entry", "--public-dir", dir, "--separate-audio-to", wave]);
    const pixels = run([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(pixels.length).toBe(8 * 32 * 16 * 3);
    const color = (frame: number) => {
      const i = ((frame * 16 + 8) * 32 + 16) * 3;
      return pixels[i]! > 200 ? "red" : pixels[i + 1]! > 200 ? "green" : "black";
    };
    expect(Array.from({length: 8}, (_, i) => color(i))).toEqual(["black","red","green","red","green","red","green","black"]);
    const pcm = run([ffmpeg, "-v", "error", "-i", wave, "-f", "s16le", "-"]);
    const stride = 1920 * 4;
    const slice = (first: number, end: number) => pcm.subarray(first * stride, end * stride);
    expect(pcm.length).toBe(8 * stride);
    expect(slice(0, 1).every(value => value === 0)).toBe(true);
    expect(slice(7, 8).every(value => value === 0)).toBe(true);
    expect(slice(1, 3).some(value => value !== 0)).toBe(true);
    expect(slice(3, 5)).toEqual(slice(1, 3));
    expect(slice(5, 7)).toEqual(slice(1, 3));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test("decimal retiming does not put exact loop resets and nested cuts one frame late", () => {
  const timeline = { ...config, durationInFrames: 103 };
  const scene = ({ Loop, Sequence, useCurrentFrame }: Scope) => {
    const Probe = ({ name }: { name: string }) => h("i", {
      "data-clock": `${name}:${Number(useCurrentFrame().toFixed(9))}:${Loop.useLoop()?.iteration ?? "-"}`,
    });
    return () => h(Fragment, null,
      h(Sequence, { durationInFrames: 29, playbackRate: .58, loop: true, layout: "none" }, h(Probe, { name: "seqLoop" })),
      h(Loop, { durationInFrames: 29, playbackRate: .58, layout: "none" }, h(Probe, { name: "loop" })),
      h(Sequence, { durationInFrames: 29, playbackRate: .58, layout: "none" }, h(Probe, { name: "end" })),
      h(Loop, { durationInFrames: 29, playbackRate: .58, times: 1, layout: "none" }, h(Probe, { name: "limit" })),
      h(Sequence, { playbackRate: .58, layout: "none" },
        h(Sequence, { from: 29, layout: "none" }, h(Probe, { name: "start" })),
        h(Loop, { durationInFrames: 29, times: 1, layout: "none" }, h(Probe, { name: "nestedLimit" }))));
  };
  const Native = scene(native), Ref = scene(remotion);
  for (let frame = 0; frame < timeline.durationInFrames; frame++) {
    expect(markers(native.frameHtml(Native, timeline, frame)), `output frame ${frame}`)
      .toEqual(markers(referenceFrame(Ref, timeline, frame)));
  }
  expect(markers(native.frameHtml(Native, timeline, 50))).toEqual([
    "seqLoop:0:1", "loop:0:1", "start:0:-",
  ]);
});

test("visual retiming keeps working outside the native media precision budget", () => {
  const rate = 1 / 3;
  const scene = () => h(native.Sequence, { playbackRate: rate },
    h(native.Loop, { durationInFrames: 4, times: 2 }, "visual content"));
  expect(native.frameHtml(scene, config, 8)).toContain("visual content");
  const video = () => h(native.Sequence, { playbackRate: rate },
    h(native.VideoClip, { src: "clip.mp4", durationInFrames: 6 }));
  expect(() => native.frameHtml(video, config, 2)).toThrow("bounded rational representation");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("decimal loop reset reaches the same decoded video frame and React overlay", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-decimal-loop-cut-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
  function run(args: string[], stdin?: Uint8Array) {
    const proc = Bun.spawnSync(args, stdin ? { stdin } : {});
    if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
    return proc.stdout;
  }
  try {
    const entry = join(dir, "index.jsx"), out = join(dir, "reset.mp4");
    const source = Uint8Array.from(Array.from({ length: 29 * 16 * 16 * 3 }, (_, i) =>
      Math.floor(i / (16 * 16 * 3)) === 0 ? (i % 3 === 0 ? 255 : 0) : (i % 3 === 2 ? 255 : 0)));
    run([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16",
      "-framerate", "25", "-i", "pipe:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(dir, "clip.mp4")], source);
    await Bun.write(entry, `
      import { Composition, Loop, OffthreadVideo, registerRoot, staticFile } from "remotion";
      function Probe() {
        return <div style={{position:"absolute",left:16,top:0,width:16,height:16,
          background:Loop.useLoop().iteration === 0 ? "blue" : "red"}}/>;
      }
      const Scene=()=><Loop durationInFrames={29} playbackRate={.58} layout="none">
        <OffthreadVideo src={staticFile("clip.mp4")} muted style={{width:16,height:16}} />
        <Probe />
      </Loop>;
      registerRoot(()=><Composition id="Scene" component={Scene} fps={25} width={32} height={16} durationInFrames={54}/>);
    `);
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", entry, "Scene", out, "--remotion-entry",
      "--renderer", "cpu", "--public-dir", dir, "--frames", "49-51"]);
    const pixels=run([ffmpeg, "-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "-"]);
    expect(pixels.length).toBe(3 * 32 * 16 * 3);
    const color = (f: number, x: number) => {
      const i = ((f * 16 + 8) * 32 + x) * 3;
      if (pixels[i]! > 200 && pixels[i + 2]! < 40) return "red";
      if (pixels[i + 2]! > 200 && pixels[i]! < 40) return "blue";
      return "other";
    };
    expect([0, 1, 2].map(f => [color(f, 8), color(f, 24)]))
      .toEqual([["blue", "blue"], ["red", "red"], ["red", "red"]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
