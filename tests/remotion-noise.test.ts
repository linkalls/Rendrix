import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as reference from "@remotion/noise";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { noise2D, noise3D, noise4D } from "../packages/rendrix/src/remotion-noise";
import { render } from "../packages/rendrix/src/render";

test("all noise dimensions match pinned Remotion, including after seed cache turnover", () => {
  const seeds = [0, -0, -42.25, 0.001, 2 ** 53, "", "泡🌊", "a".repeat(1025),
    ...Array.from({ length: 37 }, (_, i) => i % 2 ? i ** 2 : "particles-" + i)];
  const distributions = [
    [0, 0, 0, 0], [-0.25, 0.99, 1.12, -8.25], [10000.125, 20000.25, -3, 0],
    ...Array.from({ length: 64 }, (_, i) => [(i - 9) / 2.81, i / -121, Math.sin(i), Math.cos(i)]),
  ];
  for (const seed of [...seeds, "泡🌊", -42.25]) {
    for (const [x, y, z, w] of distributions as [number, number, number, number][]) {
      expect(noise2D(seed, x, y)).toBe(reference.noise2D(seed, x, y));
      expect(noise3D(seed, x, y, z)).toBe(reference.noise3D(seed, x, y, z));
      expect(noise4D(seed, x, y, z, w)).toBe(reference.noise4D(seed, x, y, z, w));
    }
  }
  expect(() => noise2D(null as never, 0, 0)).toThrow("Noise seed");
  expect(() => noise3D(Infinity, 0, 0, 0)).toThrow("Noise seed");
  expect(() => noise4D(0, 0, 0, 0, NaN)).toThrow("Noise coordinates");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("noise imports drive native rendered pixels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-noise-"));
  const input = join(dir, "entry.jsx");
  try {
    const count = 24;
    await Bun.write(input, `
      import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
      import { noise2D, noise3D, noise4D } from "@remotion/noise";
      function Scene() {
        const t = useCurrentFrame() / 15;
        const ink = [noise2D("泡🌊", t, .7), noise3D(3.5, t, -.3, .01), noise4D("light", -.2, .7, t, 0.1)];
        return <AbsoluteFill style={{backgroundColor:"rgb(" + ink.map(x => Math.floor(100 * (x + 1))).join(",") + ")"}} />;
      }
      registerRoot(() => <Composition id="Noise" component={Scene} width={16} height={16} fps={30} durationInFrames={${count}} />);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const rawFrames = join(dir, "frames.rgba");
    const result = await render({ input, out: join(dir, "noise.mp4"), rawFrames, remotionEntry: true, renderer: "cpu" });
    expect(result).toMatchObject({ frames: count, backend: "cpu" });
    const actual = await readFile(rawFrames);
    expect(actual.byteLength).toBe(count * 16 * 16 * 4);
    for (let f = 0; f < count; f++) {
      const t = f / 15;
      const expected = [reference.noise2D("泡🌊", t, .7), reference.noise3D(3.5, t, -.3, .01),
        reference.noise4D("light", -.2, .7, t, .1)].map(x => Math.floor(100 * (x + 1)));
      for (const pixel of [0, 127, 255]) {
        const offset = (f * 256 + pixel) * 4;
        expect([...actual.subarray(offset, offset + 4)]).toEqual([...expected, 255]);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);
