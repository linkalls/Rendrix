import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTransform, matrix, rotate, scale, scaleX, scaleY, translateX, translateY } from "../packages/rendrix/src/remotion-transform";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { listCompositions, render } from "../packages/rendrix/src/render";

test("2D CSS transform helpers retain units, defaults and composition order", () => {
  expect(makeTransform([translateX(12), translateY("-10%"), rotate(0.5, "turn"), scale(2)])).toBe(
    "translateX(12px) translateY(-10%) rotate(0.5turn) scale(2, 2)",
  );
  expect(makeTransform([])).toBe("");
  expect(matrix(1, 0, 0, 1, 12, -4)).toBe("matrix(1, 0, 0, 1, 12, -4)");
  expect(rotate("15rad")).toBe("rotate(15rad)");
  expect(scaleX(0) + scaleY(-0.5)).toBe("scaleX(0)scaleY(-0.5)");
  expect(() => translateY(Infinity)).toThrow(TypeError);
  expect(() => rotate("invalid" as never)).toThrow(TypeError);
});

test("scoped transform helpers work at entry load and in a native frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transform-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      import {makeTransform, translateX, translateY} from "@remotion/animation-utils";
      const available = makeTransform([translateX(1)]) === "translateX(1px)";
      function Scene() {
        const transform = makeTransform([translateX(useCurrentFrame() * 4), translateY(2)]);
        return <AbsoluteFill style={{backgroundColor:"black"}}>
          <div style={{position:"absolute",left:0,top:0,width:4,height:4,backgroundColor:"red",transform}} />
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id={available ? "Transforms" : "Missing"} component={Scene} width={16} height={16} fps={10} durationInFrames={2}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const unsupported = join(dir, "unsupported.ts");
    await Bun.write(unsupported, 'import {interpolateStyles, rotateX} from "@remotion/animation-utils";');
    expect((await checkCompatibility(unsupported)).issues.map(({api}) => api)).toEqual([
      "@remotion/animation-utils:interpolateStyles", "@remotion/animation-utils:rotateX",
    ]);
    expect((await listCompositions(input, {remotionEntry: true}))[0].id).toBe("Transforms");
    if (process.env.RENDRIX_ENGINE) {
      const rawFrames = join(dir, "frames.rgba");
      await render({input, out: join(dir, "out.mp4"), rawFrames, remotionEntry: true, renderer: "cpu"});
      const frames = await readFile(rawFrames);
      expect(frames.byteLength).toBe(2 * 16 * 16 * 4);
      const pixel = (frame: number, x: number, y: number) => {
        const offset = (frame * 256 + y * 16 + x) * 4;
        return [...frames.subarray(offset, offset + 4)];
      };
      expect(pixel(0, 2, 0)).toEqual([0, 0, 0, 255]);
      expect(pixel(0, 2, 3)).toEqual([255, 0, 0, 255]);
      expect(pixel(1, 2, 3)).toEqual([0, 0, 0, 255]);
      expect(pixel(1, 6, 3)).toEqual([255, 0, 0, 255]);
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 25_000);
