import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameHtml, useCurrentFrame } from "rendrix";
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
