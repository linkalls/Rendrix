import { test, expect } from "bun:test";
import { AbsoluteFill, Sequence, useCurrentFrame, frameHtml, interpolate, Easing, spring } from "../packages/rendrix/src/index";

const config = { width: 320, height: 180, fps: 30, durationInFrames: 90 };
function Clock() { return <span>local-frame={useCurrentFrame()}</span>; }
function Composition() {
  return <AbsoluteFill style={{ background: "red" }}><Sequence from={10} durationInFrames={20} layout="none">
    <Sequence from={5} durationInFrames={3} layout="none"><Clock /></Sequence>
  </Sequence></AbsoluteFill>;
}
test("nested Sequence offsets frames, clips boundaries and supports layout none", () => {
  expect(frameHtml(Composition, config, 14)).not.toContain("local-frame");
  expect(frameHtml(Composition, config, 15)).toContain("local-frame=0");
  expect(frameHtml(Composition, config, 17)).toContain("local-frame=2");
  expect(frameHtml(Composition, config, 18)).not.toContain("local-frame");
  expect(frameHtml(Composition, config, 30)).not.toContain("local-frame");
  expect(frameHtml(Composition, config, 15)).toContain("position:absolute");
  expect(frameHtml(Composition, config, 15)).toContain("background:red");
  function Preroll() { return <Sequence from={-20} layout="none"><Clock /></Sequence>; }
  expect(frameHtml(Preroll, config, 89)).toContain("local-frame=109");
});
test("multi-keyframe interpolation respects descending outputs, clamping and easing", () => {
  expect(interpolate(-1, [0, 10, 20], [0, 100, 50])).toBe(0);
  expect(interpolate(10, [0, 10, 20], [0, 100, 50])).toBe(100);
  expect(interpolate(15, [0, 10, 20], [0, 100, 50])).toBe(75);
  expect(interpolate(25, [0, 10, 20], [0, 100, 50])).toBe(50);
  expect(interpolate(5, [0, 10], [0, 100], { easing: Easing.quad })).toBe(25);
  expect(Easing.inOut(Easing.quad)(0.5)).toBe(0.5);
  expect(Easing.out(Easing.quad)(0.5)).toBe(0.75);
  for (const range of [[0], [0, 0], [1, 0], [0, NaN]]) {
    expect(() => interpolate(1, range, [0, 1])).toThrow();
  }
});
test("spring matches the analytic response for under, critical and overdamping", () => {
  expect(spring({ frame: 0, fps: 30 })).toBe(0);
  expect(spring({ frame: -5, fps: 30 })).toBe(0);
  expect(spring({ frame: 30, fps: 30, config: { damping: 0 } })).toBeCloseTo(1 - Math.cos(10), 10);
  expect(spring({ frame: 30, fps: 30, config: { damping: 20 } })).toBeCloseTo(1 - 11 * Math.exp(-10), 10);
  expect(spring({ frame: 600, fps: 30, config: { damping: 40 } })).toBeCloseTo(1, 6);
  expect(Number.isFinite(spring({ frame: 1e6, fps: 30, config: { damping: 1e8 } }))).toBe(true);
  expect(spring({ frame: 10, fps: 30, config: { damping: 0, overshootClamping: true } })).toBe(1);
  expect(spring({ frame: 15, fps: 30 })).toBe(spring({ frame: 30, fps: 60 }));
  expect(() => spring({ frame: 1, fps: 0 })).toThrow();
  expect(() => spring({ frame: 1, fps: 30, config: { mass: 0 } })).toThrow();
  expect(() => spring({ frame: 1, fps: 30, config: { mass: Number.MIN_VALUE } })).toThrow();
});
