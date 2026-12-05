import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { random as reference } from "remotion";
import { random } from "../packages/rendrix/src/remotion-random";
import { listCompositions, render } from "../packages/rendrix/src/render";

test("scoped random reproduces Remotion for numeric and UTF-16 string seeds", () => {
  const seeds = [0, -0, 0.125, -23.125, 2 ** 53, Number.MIN_VALUE, NaN, Infinity, "", "Rendrix", "火🌌"];
  for (let n = 0; n < 100; n++) seeds.push(n / 7 - 4, `particle-${n}`);
  for (const seed of seeds) expect(random(seed)).toBe(reference(seed));
  expect(random(null)).toBeGreaterThanOrEqual(0);
  expect(random(null)).toBeLessThan(1);
  expect(() => random(3, 4)).toThrow("takes only one argument");
  expect(() => random(true as never)).toThrow("must be a number or a string");
});

test("a scoped entry can call seeded random at module load and in native scenes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-random-"));
  try {
    const input = join(dir, "entry.jsx");
    const seed = "火🌌";
    const suffix = Math.floor(reference(seed) * 10_000);
    await Bun.write(input, `
      import React from "react";
      import {AbsoluteFill, Composition, random, registerRoot, useCurrentFrame} from "remotion";
      const id = "Particles-" + Math.floor(random(${JSON.stringify(seed)}) * 10000);
      function Scene() {
        const n = Math.floor(random("particle-" + useCurrentFrame()) * 256);
        return <AbsoluteFill style={{ backgroundColor: "rgb(" + n + ", 0, 0)" }} />;
      }
      registerRoot(() => <Composition id={id} component={Scene} width={16} height={16} fps={10} durationInFrames={3}/>);
    `);
    expect((await listCompositions(input, { remotionEntry: true }))[0].id).toBe(`Particles-${suffix}`);
    if (process.env.RENDRIX_ENGINE) {
      const rawFrames = join(dir, "frames.rgba");
      await render({input, out: join(dir, "out.mp4"), rawFrames, remotionEntry: true, renderer: "cpu"});
      const frames = await readFile(rawFrames);
      expect(frames.byteLength).toBe(3 * 16 * 16 * 4);
      for (let frame = 0; frame < 3; frame++) {
        const red = Math.floor(reference("particle-" + frame) * 256);
        expect([...frames.subarray(frame * 1024, frame * 1024 + 4)]).toEqual([red, 0, 0, 255]);
      }
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 25_000);
