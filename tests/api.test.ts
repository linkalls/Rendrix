import { test, expect } from "bun:test";
import { frameHtml, interpolate, validateConfig } from "../packages/rendrix/src/index";
import Intro, { config } from "../examples/intro";
test("frame hooks feed React SSR with deterministic frame state", () => {
  const first = frameHtml(Intro, config, 0);
  expect(first).toContain("0 / 149");
  expect(first).toContain("left:72px");
  expect(first).toBe(frameHtml(Intro, config, 0));
  const last = frameHtml(Intro, config, 149);
  expect(last).toContain("149 / 149");
  expect(last).toContain("left:772px");
});
test("interpolate clamps and validates range", () => {
  expect(interpolate(-1, [0,10], [0,100])).toBe(0);
  expect(interpolate(5, [0,10], [0,100])).toBe(50);
  expect(interpolate(11, [0,10], [0,100])).toBe(100);
  expect(() => interpolate(1, [0,0], [0,1])).toThrow();
});
test("invalid video configurations fail before spawning", () => {
  validateConfig(config);
  for (const bad of [{ width: 1279 }, { fps: 0 }, { durationInFrames: NaN }, { height: 10000 }]) {
    expect(() => validateConfig({ ...config, ...bad })).toThrow();
  }
});
