import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameHtml, Sequence, useCurrentFrame, useRemotionVideoConfig } from "rendrix";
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

test("per-scene transition rates match pinned scene frames, progress and fractional overlay anchors", () => {
  const cases = [
    { a: 2, b: 1, rate: 1, offset: 0, type: "cut" },
    { a: 1.5, b: 2, rate: .8, offset: -1, type: "cut" },
    { a: .5, b: 2, rate: 1.25, offset: 2, type: "cut" },
    { a: 2, b: .5, rate: 1, offset: 0, type: "overlay" },
    { a: 1.5, b: 2, rate: .5, offset: 1, type: "overlay" },
    { a: 2, b: 1, rate: .5, offset: -3, type: "overlapping" },
    { a: .5, b: 1.25, rate: .5, offset: 0, type: "bookends" },
    { a: 2, b: .5, rate: .5, offset: 0, type: "hidden" },
  ] as const;
  const cfg = { ...config, durationInFrames: 38 };
  for (const c of cases) {
    const scene = (T: typeof TransitionSeries, timing: typeof linearTiming, frame: typeof useCurrentFrame,
      progress: typeof useTransitionProgress) => {
      const Signal = ({ id }: { id: string }) => {
        const p = progress();
        const results = [id, frame(), p.entering, p.exiting];
        return <i data-signal={results.map(x => typeof x === "number" ? Number(x.toFixed(8)) : x).join(":")}/>;
      };
      const cut = () => <T.Transition timing={timing({ durationInFrames: 2 })}/>;
      return () => <T from={1} playbackRate={c.rate}>
        {c.type === "bookends" && cut()}
        <T.Sequence durationInFrames={7} playbackRate={c.a} trimBefore={1}>
          <Signal id="a"/>
        </T.Sequence>
        {c.type === "overlay" ? <T.Overlay durationInFrames={3} offset={1}><Signal id="overlay"/></T.Overlay> : cut()}
        <T.Sequence durationInFrames={6} offset={c.offset} playbackRate={c.b}
          hidden={c.type === "hidden"} freeze={c.type === "bookends" ? 1 : undefined}>
          <Signal id="b"/>
        </T.Sequence>
        {c.type === "overlapping" && <T.Transition timing={timing({ durationInFrames: 5 })}/>}
        <T.Sequence durationInFrames={5}><Signal id="c"/></T.Sequence>
        {c.type === "bookends" && cut()}
      </T>;
    };
    const native = scene(TransitionSeries, linearTiming, useCurrentFrame, useTransitionProgress);
    const ref = scene(reference.TransitionSeries, reference.linearTiming, remotion.useCurrentFrame,
      reference.useTransitionProgress);
    for (let f = 0; f < cfg.durationInFrames; f++) {
      const signals = (html: string) => html.match(/data-signal="[^"]+"/g);
      expect(signals(frameHtml(native, cfg, f)), `${JSON.stringify(c)}, f${f}`)
        .toEqual(signals(referenceFrame(ref, cfg, f)));
    }
  }
});

test("retimed transitions reject overlong cuts but allow short authored scenes slowed in series time", () => {
  const T = TransitionSeries;
  const duration8 = <T.Sequence durationInFrames={8}/>;
  const short = <T.Sequence durationInFrames={9} playbackRate={3}/>;
  const slower = <T.Sequence durationInFrames={2} playbackRate={.5}><b>slower</b></T.Sequence>;
  const cut = (durationInFrames: number) => <T.Transition timing={linearTiming({ durationInFrames })}/>;
  expect(() => frameHtml(() => <T>{short}{cut(4)}{duration8}</T>, config, 0)).toThrow("longer");
  expect(() => frameHtml(() => <T>{duration8}{cut(4)}{short}</T>, config, 0)).toThrow("covering");
  expect(frameHtml(() => <T>{slower}{cut(3)}{duration8}</T>, config, 3)).toContain("<b>slower</b>");
  expect(frameHtml(() => <T>{duration8}{cut(3)}{slower}</T>, config, 5)).toContain("<b>slower</b>");
  expect(() => frameHtml(() => <T>{duration8}<T.Sequence durationInFrames={4} playbackRate={0}/></T>, config, 0))
    .toThrow("playbackRate must be positive");
  const fractionalCuts = () => <T>
    {Array.from({ length: 6 }, (_, i) => <T.Sequence key={i} durationInFrames={1} playbackRate={.6}><b>{i}</b></T.Sequence>)}
    <T.Sequence durationInFrames={2}><b>end</b></T.Sequence>
  </T>;
  expect(frameHtml(fractionalCuts, config, 5)).toContain("<b>3</b>");
  expect(frameHtml(fractionalCuts, config, 9)).toContain("<b>5</b>");
  expect(frameHtml(fractionalCuts, config, 10)).toContain("<b>end</b>");
  expect(frameHtml(fractionalCuts, config, 10)).not.toContain("<b>5</b>");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export keeps a half-frame transition cut and retimes the scene contents only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-item-speed-"));
  try {
    const input = join(dir, "entry.jsx"), raw = join(dir, "pixels.rgba");
    await Bun.write(input, `
      import React from "react";
      import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
      import { TransitionSeries as T, linearTiming } from "@remotion/transitions";
      const Middle = () => <AbsoluteFill style={{backgroundColor: useCurrentFrame() < 2 ? "lime" : "blue"}}/>;
      const Tail = () => <AbsoluteFill style={{backgroundColor: useCurrentFrame() === .5 ? "yellow" : "white"}}/>;
      const Scene = () => <AbsoluteFill style={{backgroundColor:"black"}}>
        <T>
          <T.Sequence durationInFrames={7} playbackRate={2}><AbsoluteFill style={{backgroundColor:"red"}}/></T.Sequence>
          <T.Transition timing={linearTiming({durationInFrames:2})}/>
          <T.Sequence durationInFrames={6} playbackRate={2}><Middle/></T.Sequence>
          <T.Sequence durationInFrames={2}><Tail/></T.Sequence>
        </T>
      </AbsoluteFill>;
      registerRoot(() => <Composition id="ItemSpeed" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    const p = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
      "--composition", "ItemSpeed", "--out", join(dir, "speed.mp4"), "--raw-frames", raw], { stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    if (code) throw Error(err);
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(config.width * config.height * 4 * config.durationInFrames);
    const pixel = (f: number, x: number) => {
      const i = ((f * config.height + 12) * config.width + x) * 4;
      return [...bytes.subarray(i, i + 4)];
    };
    const R = [255,0,0,255], G = [0,255,0,255], B = [0,0,255,255];
    expect([pixel(1, 6), pixel(2, 6), pixel(2, 30), pixel(3, 30), pixel(3, 58), pixel(4, 58),
      pixel(5, 6), pixel(6, 6), pixel(7, 6)])
      .toEqual([R, G, R, B, R, B, [255,255,0,255], [255,255,255,255], [0,0,0,255]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU audio aligns when a fractional transition cut lands on a whole output frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-item-audio-"));
  try {
    const input = join(dir, "entry.jsx"), mix = join(dir, "mix.wav");
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    const run = async (args: string[]) => {
      const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
      const [stdout, err, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).text(), p.exited]);
      if (code) throw Error(err);
      return stdout;
    };
    for (const [id, hz] of [["a", 450], ["b", 660]] as const) {
      await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=1`,
        "-ac", "2", "-c:a", "pcm_s16le", join(dir, `${id}.wav`)]);
    }
    await Bun.write(input, `
      import React from "react";
      import {Composition, Html5Audio, registerRoot, staticFile} from "remotion";
      import {TransitionSeries as T, linearTiming} from "@remotion/transitions";
      const Scene = () => <T from={1} playbackRate={.5}>
        <T.Sequence durationInFrames={7} playbackRate={2}><Html5Audio src={staticFile("a.wav")} trimAfter={7}/></T.Sequence>
        <T.Transition timing={linearTiming({durationInFrames:2})}/>
        <T.Sequence durationInFrames={6} playbackRate={2}><Html5Audio src={staticFile("b.wav")} trimAfter={6}/></T.Sequence>
      </T>;
      registerRoot(() => <Composition id="Aligned" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    await run([process.execPath, cli, "render", input, "Aligned", join(dir, "aligned.mp4"), "--remotion-entry",
      "--renderer", "cpu", "--public-dir", dir, "--separate-audio-to", mix]);
    const pcm = new DataView(await run([ffmpeg, "-v", "error", "-i", mix, "-c:a", "pcm_f32le", "-f", "f32le", "-"]));
    const perFrame = 48000 / config.fps;
    expect(pcm.byteLength).toBe(perFrame * config.durationInFrames * 8);
    const audible = (frame: number, hz: number) => {
      let real = 0, imag = 0;
      for (let i = 0; i < perFrame; i++) {
        const phase = 2 * Math.PI * hz * i / 48000, sample = pcm.getFloat32((frame * perFrame + i) * 8, true);
        real += sample * Math.cos(phase);
        imag += sample * Math.sin(phase);
      }
      return 2 * Math.hypot(real, imag) / perFrame > .03;
    };
    expect(Array.from({ length: config.durationInFrames }, (_, f) => [audible(f, 450), audible(f, 660)]))
      .toEqual(Array.from({ length: config.durationInFrames }, (_, f) => [f >= 1 && f <= 7, f >= 4 && f <= 9]));
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);

test("TransitionSeries wrapper loops match pinned Remotion after trimming and retiming", () => {
  const cfg = { ...config, durationInFrames: 40 };
  const cases = [
    { from: 2, trimBefore: 0, playbackRate: 1, joining: "cut", nested: false },
    { from: -2, trimBefore: 2, playbackRate: 1, joining: "cut", nested: false },
    { from: 1, trimBefore: 1, playbackRate: 1.5, joining: "cut", nested: true },
    { from: 1, trimBefore: 0, playbackRate: .5, joining: "overlay", nested: true },
    { from: 0, trimBefore: 2, playbackRate: 2, joining: "overlay", nested: false },
    { from: 1, trimBefore: 0, playbackRate: 1, joining: "cut", nested: true, freeze: 4 },
  ];
  for (const { joining, nested, ...params } of cases) {
    const scene = (T: typeof TransitionSeries, S: typeof Sequence, timing: typeof linearTiming,
      frame: typeof useCurrentFrame, progress: typeof useTransitionProgress) => {
      const State = ({ id }: { id: string }) => {
        const { entering, exiting } = progress();
        const phase = [frame(), entering, exiting].map(v => Number(v.toFixed(8))).join(":");
        return <i data-phase={id + ":" + phase}/>;
      };
      const series = <T durationInFrames={8} {...params} loop>
        <T.Sequence durationInFrames={6}><State id="a"/></T.Sequence>
        {joining === "cut" ? <T.Transition timing={timing({ durationInFrames: 2 })}/>
          : <T.Overlay durationInFrames={3} offset={-1}><State id="ol"/></T.Overlay>}
        <T.Sequence durationInFrames={6} trimBefore={1}><State id="b"/></T.Sequence>
      </T>;
      return () => nested ? <S from={4} durationInFrames={24}>{series}</S> : series;
    };
    const native = scene(TransitionSeries, Sequence, linearTiming, useCurrentFrame, useTransitionProgress);
    const pinned = scene(reference.TransitionSeries, remotion.Sequence, reference.linearTiming,
      remotion.useCurrentFrame, reference.useTransitionProgress);
    const signals = (html: string) => html.match(/data-phase="[^"]+"/g);
    for (let f = 0; f < cfg.durationInFrames; f++) {
      expect(signals(frameHtml(native, cfg, f)), JSON.stringify({ ...params, joining, nested, frame: f }))
        .toEqual(signals(referenceFrame(pinned, cfg, f)));
    }
  }
  expect(() => frameHtml(() => <TransitionSeries loop>{null}</TransitionSeries>, cfg, 0))
    .toThrow("TransitionSeries loop requires durationInFrames");
  const itemLoop = { loop: true };
  expect(() => frameHtml(() => <TransitionSeries>
    <TransitionSeries.Sequence durationInFrames={3} {...itemLoop}/>
  </TransitionSeries>, cfg, 0)).toThrow("does not accept loop");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export repeats transition pixels and audio together and stops at the parent edge", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transition-loop-"));
  const run = async (args: string[]) => {
    const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    const [bytes, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited]);
    if (code) throw Error(err);
    return bytes;
  };
  try {
    const input = join(dir, "entry.jsx"), raw = join(dir, "pixels.rgba"), mix = join(dir, "mix.wav");
    const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
    for (const [name, hz] of [["a", 450], ["b", 660]] as const) {
      await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=48000:duration=1`,
        "-ac", "2", "-c:a", "pcm_s16le", join(dir, name + ".wav")]);
    }
    await Bun.write(input, `
      import React from "react";
      import {AbsoluteFill, Composition, Html5Audio, Sequence, registerRoot, staticFile, useCurrentFrame} from "remotion";
      import {TransitionSeries as T, linearTiming} from "@remotion/transitions";
      const Incoming = () => <AbsoluteFill style={{backgroundColor:useCurrentFrame() < 2 ? "blue" : "lime"}}/>;
      const Scene = () => <AbsoluteFill style={{backgroundColor:"black"}}>
        <Sequence from={1} durationInFrames={11}>
          <T from={1} durationInFrames={8} playbackRate={2} loop>
            <T.Sequence durationInFrames={6}>
              <AbsoluteFill style={{backgroundColor:"red"}}/><Html5Audio src={staticFile("a.wav")} trimAfter={6}/>
            </T.Sequence>
            <T.Transition timing={linearTiming({durationInFrames:2})}/>
            <T.Sequence durationInFrames={6}>
              <Incoming/><Html5Audio src={staticFile("b.wav")} trimAfter={6}/>
            </T.Sequence>
          </T>
        </Sequence>
      </AbsoluteFill>;
      registerRoot(() => <Composition id="Cycle" component={Scene} {...${JSON.stringify(config)}}/>);
    `);
    const render = (name: string) => [process.execPath, cli, "render", input, "Cycle", join(dir, name + ".mp4"),
      "--remotion-entry", "--renderer", "cpu", "--public-dir", dir];
    await run([...render("pixels"), "--raw-frames", raw]);
    await run([...render("sound"), "--separate-audio-to", mix]);
    const bytes = await readFile(raw);
    expect(bytes.length).toBe(config.width * config.height * 4 * config.durationInFrames);
    const frames = Array.from({ length: config.durationInFrames }, (_, f) => {
      const i = ((f * config.height + 12) * config.width + 32) * 4;
      return [...bytes.subarray(i, i + 4)];
    });
    const R = [255,0,0,255], G = [0,255,0,255], K = [0,0,0,255];
    expect(frames).toEqual([K,K,R,R,R,G,R,R,R,G,R,R,K,K]);
    const pcm = new DataView(await run([ffmpeg, "-v", "error", "-i", mix, "-c:a", "pcm_f32le", "-f", "f32le", "-"]));
    const perFrame = 48000 / config.fps;
    expect(pcm.byteLength).toBe(perFrame * config.durationInFrames * 8);
    const audible = (f: number, hz: number) => {
      let a = 0, b = 0;
      for (let i = 0; i < perFrame; i++) {
        const phase = 2 * Math.PI * hz * i / 48000;
        const v = pcm.getFloat32((f * perFrame + i) * 8, true);
        a += v * Math.cos(phase); b += v * Math.sin(phase);
      }
      return 2 * Math.hypot(a, b) / perFrame > .03;
    };
    expect(Array.from({ length: config.durationInFrames }, (_, f) => [audible(f, 450), audible(f, 660)]))
      .toEqual(Array.from({ length: config.durationInFrames }, (_, f) => {
        const visible = f >= 2 && f < 12, phase = (f - 2) % 4;
        return [visible && phase <= 2, visible && phase >= 2];
      }));
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
