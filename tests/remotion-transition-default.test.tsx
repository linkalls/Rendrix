import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameHtml, useCurrentFrame, useRemotionVideoConfig } from "rendrix";
import { linearTiming, TransitionSeries, useTransitionProgress } from "../packages/rendrix/src/remotion-transitions";
import { referenceFrame, remotion } from "./reference-remotion-ssr";

const reference = createRequire(import.meta.url)("@remotion/transitions");
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const config = { width: 64, height: 32, fps: 30, durationInFrames: 14 };

test("transition offsets, hidden slots and local progress match the pinned reference clock", () => {
  for (const [first, offset, cut, overlay, hidden] of [
    [0, 0, true, false, false],
    [1, 2, true, false, false],
    [0, -1, true, false, false],
    [0, -9, true, false, false],
    [-2, 2, false, true, false],
    [0, -1, false, true, false],
    [0, 1, true, false, true],
  ] as const) {
    const scene = (T: typeof TransitionSeries, timing: typeof linearTiming,
      frame: typeof useCurrentFrame, progress: typeof useTransitionProgress) => () => {
      const Signal = ({ id }: { id: string }) => {
        const f = frame();
        const { entering, exiting } = progress();
        return <i data-id={id} data-frame={f} data-in={entering} data-out={exiting}/>;
      };
      return <T>
        <T.Sequence durationInFrames={4} offset={first}><Signal id="a"/></T.Sequence>
        {cut && <T.Transition timing={timing({ durationInFrames: 2 })}/>}
        {overlay && <T.Overlay durationInFrames={2}><Signal id="o"/></T.Overlay>}
        <T.Sequence durationInFrames={5} trimBefore={1} offset={offset} hidden={hidden}><Signal id="b"/></T.Sequence>
        <T.Sequence durationInFrames={2}><Signal id="c"/></T.Sequence>
      </T>;
    };
    const ref = scene(reference.TransitionSeries, reference.linearTiming, remotion.useCurrentFrame, reference.useTransitionProgress);
    const native = scene(TransitionSeries, linearTiming, useCurrentFrame, useTransitionProgress);
    for (let f = 0; f < config.durationInFrames; f++) {
      const referenceHtml = referenceFrame(ref, config, f);
      const nativeHtml = frameHtml(native, config, f);
      expect(nativeHtml.match(/<i data-id=[^>]+>/g)).toEqual(referenceHtml.match(/<i data-id=[^>]+>/g));
      if (cut && first === 0 && offset === 0 && f === 3) {
        expect(referenceHtml).toContain("translateX(-50%)");
        expect(nativeHtml).toContain("translateX(-50%)");
      }
    }
  }
  const malformed = () => <TransitionSeries>
    <TransitionSeries.Sequence durationInFrames={4} offset={0.5}/>
  </TransitionSeries>;
  expect(() => frameHtml(malformed, config, 0)).toThrow("integer offset");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped missing presentation slides native pixels; signed offsets shift exported cuts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-default-"));
  try {
    const input = join(dir, "input.jsx");
    const out = join(dir, "out.mp4");
    const raw = join(dir, "pixels.rgba");
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Composition, registerRoot } from "remotion";
      import { TransitionSeries as T, linearTiming } from "@remotion/transitions";
      import { slide } from "@remotion/transitions/slide";
      import { fade } from "@remotion/transitions/fade";
      const Scene = ({mode}) => <AbsoluteFill style={{background:"black"}}><T>
        <T.Sequence durationInFrames={4}><AbsoluteFill style={{background:"red"}}/></T.Sequence>
        {mode !== "offset" && <T.Transition timing={linearTiming({durationInFrames:2})}
          {...(mode === "default" ? {} : {presentation:mode==="fade" ? fade() : slide()})}/>}
        <T.Sequence durationInFrames={4} offset={mode==="offset" ? 2 : 0}>
          <AbsoluteFill style={{background:"blue"}}/>
        </T.Sequence>
        {mode==="offset" && <T.Sequence durationInFrames={4} offset={-1}><AbsoluteFill style={{background:"lime"}}/></T.Sequence>}
      </T></AbsoluteFill>;
      registerRoot(() => <>{["default","slide","fade","offset"].map(id =>
        <Composition key={id} id={id} component={Scene} defaultProps={{mode:id}} {...${JSON.stringify(config)}}/>
      )}</>);
    `);
    const render = async (name: string) => {
      const p = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
        "--composition", name, "--out", out, "--raw-frames", raw], { stdout: "ignore", stderr: "pipe" });
      const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
      if (code) throw Error(err);
      const bytes = await readFile(raw);
      expect(bytes.length).toBe(config.width * config.height * 4 * config.durationInFrames);
      return bytes;
    };
    const defaultFrames = await render("default");
    expect(defaultFrames.equals(await render("slide"))).toBe(true);
    expect(defaultFrames.equals(await render("fade"))).toBe(false);
    const pixel = (rgba: Buffer, frame: number, x: number) => {
      const at = ((frame * config.height + 12) * config.width + x) * 4;
      return [...rgba.subarray(at, at + 4)];
    };
    expect(pixel(defaultFrames, 3, 12)).toEqual([0, 0, 255, 255]);
    expect(pixel(defaultFrames, 3, 52)).toEqual([255, 0, 0, 255]);
    const shifted = await render("offset");
    expect([3, 4, 5, 6, 8, 9, 12, 13].map(f => pixel(shifted, f, 12))).toEqual([
      [255, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 255, 255],
      [0, 0, 255, 255], [0, 255, 0, 255], [0, 255, 0, 255], [0, 0, 0, 255],
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);

test("styled transition wrappers and frozen scene clocks match the pinned custom presentation", () => {
  for (const options of [
    {}, { from: 1, trimBefore: 2 }, { freeze: 4 }, { hidden: true },
  ]) {
    const scene = (T: typeof TransitionSeries, timing: typeof linearTiming, frame: typeof useCurrentFrame,
      videoConfig: typeof useRemotionVideoConfig, progress: typeof useTransitionProgress) => {
      const Signal = ({ id }: { id: string }) => {
        const { entering, exiting } = progress();
        return <i data-id={id} data-frame={frame()} data-duration={videoConfig().durationInFrames}
          data-in={entering} data-out={exiting}/>;
      };
      const cut = (id: string) => <T.Transition timing={timing({ durationInFrames: 2 })}
        presentation={{ props: {}, component: ({ children, presentationDirection, presentationProgress }: {
          children: ReactNode; presentationDirection: string; presentationProgress: number;
        }) => <section data-id={id} data-frame={frame()} data-side={presentationDirection}
          data-progress={presentationProgress}>{children}</section> }}/>;
      return () => <T {...options} durationInFrames={10} className="layout" style={{ left: 3 }}>
        <T.Sequence durationInFrames={4} className="first" style={{ left: 5 }}><Signal id="a"/></T.Sequence>
        {cut("ab")}
        <T.Sequence durationInFrames={6} className="middle" style={{ left: 7 }} trimBefore={1} freeze={2}><Signal id="b"/></T.Sequence>
        {cut("bc")}
        <T.Sequence durationInFrames={4} className="last"><Signal id="c"/></T.Sequence>
      </T>;
    };
    const native = scene(TransitionSeries, linearTiming, useCurrentFrame, useRemotionVideoConfig, useTransitionProgress);
    const pinned = scene(reference.TransitionSeries, reference.linearTiming, remotion.useCurrentFrame,
      remotion.useVideoConfig, reference.useTransitionProgress);
    const normalized = (html: string) => html.replace(/ style="[^"]*"/g, "");
    for (let f = 0; f < config.durationInFrames; f++) {
      const markup = frameHtml(native, config, f).match(/<body>([\s\S]*)<\/body>/)![1]!;
      expect(normalized(markup)).toBe(normalized(referenceFrame(pinned, config, f)));
    }
    if (!options.hidden && options.from === undefined && options.freeze === undefined) {
      const initial = frameHtml(native, config, 0);
      expect(initial).toMatch(/class="layout"[^>]*left:3px/);
      expect(initial).toMatch(/class="first"[^>]*left:5px/);
    }
  }
  expect(() => frameHtml(() => <TransitionSeries layout="none" style={{ left: 1 }}>
    <TransitionSeries.Sequence durationInFrames={2}/>
  </TransitionSeries>, config, 0)).toThrow("style requires layout");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native styled slide retains the scene box, applies trim, and freezes contents only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-box-"));
  try {
    const input = join(dir, "input.jsx");
    const raw = join(dir, "pixels.rgba");
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
      import { TransitionSeries as T, linearTiming } from "@remotion/transitions";
      const Paint = () => <AbsoluteFill style={{backgroundColor:useCurrentFrame() === 2 ? "lime" : "white"}}/>;
      const Scene = () => <AbsoluteFill style={{backgroundColor:"black"}}>
        <style>{".scene-b {overflow:hidden}"}</style>
        <T from={1} trimBefore={1} durationInFrames={8} style={{left:4,top:3,width:48,height:24,backgroundColor:"#888"}}>
          <T.Sequence durationInFrames={4} className="scene-a" style={{left:2,top:2,width:30,height:18,backgroundColor:"red"}}/>
          <T.Transition timing={linearTiming({durationInFrames:2})}/>
          <T.Sequence durationInFrames={5} className="scene-b" style={{left:8,top:4,width:32,height:16,backgroundColor:"blue"}} freeze={2}><Paint/></T.Sequence>
        </T>
      </AbsoluteFill>;
      registerRoot(() => <Composition id="TransitionBox" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    const p = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
      "--composition", "TransitionBox", "--out", join(dir, "out.mp4"), "--raw-frames", raw],
    { stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    if (code) throw Error(err);
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(config.width * config.height * 4 * config.durationInFrames);
    const pixel = (f: number, x: number, y = 12) => {
      const at = ((f * config.height + y) * config.width + x) * 4;
      return [...bytes.subarray(at, at + 4)];
    };
    expect([pixel(0, 12), pixel(1, 12), pixel(2, 12), pixel(3, 15), pixel(3, 35), pixel(3, 9),
      pixel(4, 35), pixel(6, 35), pixel(7, 35), pixel(9, 35)]).toEqual([
      [0, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255], [0, 0, 255, 255],
      [255, 0, 0, 255], [0, 255, 0, 255], [0, 255, 0, 255], [136, 136, 136, 255], [0, 0, 0, 255],
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);

test("whole TransitionSeries speed matches pinned Remotion for scenes, shifts, holds and overlays", () => {
  const cfg = { ...config, durationInFrames: 32 };
  for (const rate of [.5, 1, 1.25, 2]) {
    for (const joining of ["cut", "overlay"] as const) {
      const scene = (T: typeof TransitionSeries, timing: typeof linearTiming, frame: typeof useCurrentFrame,
        progress: typeof useTransitionProgress) => {
        const State = ({ id }: { id: string }) => {
          const p = progress();
          return <i data-test={[id, frame(), p.entering, p.exiting].map(v =>
            typeof v === "number" ? Number(v.toFixed(8)) : v).join(":")}/>;
        };
        return () => <T from={2} durationInFrames={10} trimBefore={1} playbackRate={rate}>
          <T.Sequence durationInFrames={6} offset={-1}><State id="first"/></T.Sequence>
          {joining === "cut"
            ? <T.Transition timing={timing({ durationInFrames: 2 })}/>
            : <T.Overlay durationInFrames={3} offset={-1}><State id="overlay"/></T.Overlay>}
          <T.Sequence durationInFrames={5} freeze={3} offset={1}><State id="next"/></T.Sequence>
          <T.Sequence durationInFrames={3}><State id="last"/></T.Sequence>
        </T>;
      };
      const native = scene(TransitionSeries, linearTiming, useCurrentFrame, useTransitionProgress);
      const pinned = scene(reference.TransitionSeries, reference.linearTiming, remotion.useCurrentFrame, reference.useTransitionProgress);
      for (let f = 0; f < cfg.durationInFrames; f++) {
        const signals = (html: string) => html.match(/data-test="[^"]+"/g);
        expect(signals(frameHtml(native, cfg, f)), `${rate} / ${joining}, frame ${f}`)
          .toEqual(signals(referenceFrame(pinned, cfg, f)));
      }
    }
  }
  const decimal = () => <TransitionSeries playbackRate={.58}>
    <TransitionSeries.Sequence durationInFrames={29}><b>before</b></TransitionSeries.Sequence>
    <TransitionSeries.Sequence durationInFrames={5}><b>after</b></TransitionSeries.Sequence>
  </TransitionSeries>;
  const exact = { ...cfg, durationInFrames: 60 };
  expect(frameHtml(decimal, exact, 49)).toContain("<b>before</b>");
  expect(frameHtml(decimal, exact, 50)).not.toContain("<b>before</b>");
  expect(frameHtml(decimal, exact, 50)).toContain("<b>after</b>");
  expect(() => frameHtml(() => <TransitionSeries playbackRate={0}>{null}</TransitionSeries>, cfg, 0))
    .toThrow("playbackRate must be positive and finite");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU render retimes the slide and ends the wrapper without changing the export length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-speed-"));
  try {
    const input = join(dir, "entry.jsx"), raw = join(dir, "pixels.rgba"), output = join(dir, "speed.mp4");
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
      import { TransitionSeries as T, linearTiming } from "@remotion/transitions";
      const Incoming = () => <AbsoluteFill style={{backgroundColor: useCurrentFrame() < 2 ? "blue" : "lime"}}/>;
      const Scene = () => <AbsoluteFill style={{backgroundColor:"black"}}>
        <T from={1} durationInFrames={10} playbackRate={2}>
          <T.Sequence durationInFrames={6}><AbsoluteFill style={{backgroundColor:"red"}}/></T.Sequence>
          <T.Transition timing={linearTiming({durationInFrames:4})}/>
          <T.Sequence durationInFrames={9}><Incoming/></T.Sequence>
        </T>
      </AbsoluteFill>;
      registerRoot(() => <Composition id="Speed" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    const proc = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
      "--composition", "Speed", "--out", output, "--raw-frames", raw], { stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    if (code) throw Error(err);
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(config.width * config.height * 4 * config.durationInFrames);
    const pixel = (f: number, x: number) => {
      const i = ((f * config.height + 12) * config.width + x) * 4;
      return [...bytes.subarray(i, i + 4)];
    };
    expect([pixel(0, 10), pixel(1, 10), pixel(2, 10), pixel(3, 10), pixel(3, 52), pixel(4, 52), pixel(5, 52), pixel(6, 10)])
      .toEqual([[0,0,0,255], [255,0,0,255], [255,0,0,255], [0,255,0,255], [255,0,0,255],
        [0,255,0,255], [0,255,0,255], [0,0,0,255]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
