import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interpolateStyles, makeTransform, matrix, rotate, scale, scaleX, scaleY, translateX, translateY } from "../packages/rendrix/src/remotion-transform";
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

test("style keyframes preserve verified Remotion interpolation conventions", () => {
  const input = [0, 10, 20];
  const styles = [
    {opacity: 0, left: "0px", color: "red", transform: "translateX(0px) scale(1,2)", display: "block"},
    {opacity: 1, left: "20px", color: "blue", transform: "translateX(20px) scale(2, 4)"},
    {opacity: 0, left: "40px", color: "white", transform: "translateX(40px) scale(3, 6)"},
  ] as const;
  expect(interpolateStyles(5, input, styles)).toEqual({
    opacity: 0.5, left: "10px", color: "rgba(128, 0, 128, 1)",
    transform: "translateX(10px) scale(1.5, 3)", display: "block",
  });
  expect(interpolateStyles(10, input, styles, {easing: [() => 0, () => 1]})).toEqual({
    opacity: 0, left: "40px", color: "rgba(255, 255, 255, 1)", transform: "translateX(40px) scale(3, 6)",
  });
  expect(interpolateStyles(-3, input, styles, {extrapolateLeft:"identity"}).left).toBe("-3px");
  expect(interpolateStyles(-3, input, styles).color).toBe("rgba(255, 0, 0, 1)");
  expect(interpolateStyles(8, input, styles, {posterize: 3}).left).toBe("12px");
  expect(interpolateStyles(23, input, styles, {extrapolateRight:"clamp"}).left).toBe("40px");
  expect(interpolateStyles(5, [0, 10], [{width:0, margin:"0px 2px"}, {width:"20px", margin:"10px 4px"}])).toEqual(
    {width:"10px", margin:"5px 3px"},
  );
  expect(interpolateStyles(5, [0, 10], [{boxShadow:"0px 1px 4px #ff0000"}, {boxShadow:"10px 3px 20px #0000ff"}])).toEqual(
    {boxShadow:"5px 2px 12px rgba(128, 0, 128, 1)"},
  );
  expect(() => interpolateStyles(5,[0,10],[{width:"10px"},{width:"20%"}])).toThrow("units");
  expect(() => interpolateStyles(5,[0,10],[{display:"block"},{display:"none"}])).toThrow("Incompatible");
  expect(() => interpolateStyles(5,[0,10,20],styles,{easing:[t=>t]})).toThrow("per segment");
  expect(() => interpolateStyles(5,[0,10,10],styles)).toThrow("strictly increasing");
});

test("scoped transform helpers work at entry load and in a native frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transform-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import React from "react";
      import {AbsoluteFill, Composition, registerRoot, useCurrentFrame} from "remotion";
      import {interpolateStyles, makeTransform, translateX, translateY} from "@remotion/animation-utils";
      const available = makeTransform([translateX(1)]) === "translateX(1px)";
      function Scene() {
        const style = interpolateStyles(useCurrentFrame(), [0, 2], [
          {transform:makeTransform([translateX(0), translateY(2)]), backgroundColor:"red"},
          {transform:makeTransform([translateX(4), translateY(2)]), backgroundColor:"blue"},
        ]);
        return <AbsoluteFill style={{backgroundColor:"black"}}>
          <div style={{position:"absolute",left:0,top:0,width:4,height:4,...style}} />
        </AbsoluteFill>;
      }
      registerRoot(() => <Composition id={available ? "Transforms" : "Missing"} component={Scene} width={16} height={16} fps={10} durationInFrames={3}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const unsupported = join(dir, "unsupported.ts");
    await Bun.write(unsupported, 'import {rotateX} from "@remotion/animation-utils";');
    expect((await checkCompatibility(unsupported)).issues.map(({api}) => api)).toEqual([
      "@remotion/animation-utils:rotateX",
    ]);
    expect((await listCompositions(input, {remotionEntry: true}))[0].id).toBe("Transforms");
    if (process.env.RENDRIX_ENGINE) {
      const rawFrames = join(dir, "frames.rgba");
      await render({input, out: join(dir, "out.mp4"), rawFrames, remotionEntry: true, renderer: "cpu"});
      const frames = await readFile(rawFrames);
      expect(frames.byteLength).toBe(3 * 16 * 16 * 4);
      const pixel = (frame: number, x: number, y: number) => {
        const offset = (frame * 256 + y * 16 + x) * 4;
        return [...frames.subarray(offset, offset + 4)];
      };
      expect(pixel(0, 2, 0)).toEqual([0, 0, 0, 255]);
      expect(pixel(0, 2, 3)).toEqual([255, 0, 0, 255]);
      expect(pixel(1, 4, 3)).toEqual([128, 0, 128, 255]);
      expect(pixel(2, 2, 3)).toEqual([0, 0, 0, 255]);
      expect(pixel(2, 6, 3)).toEqual([0, 0, 255, 255]);
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 25_000);

test("style wrap picks the keyframe segment after wrapping the entire range", () => {
  const styles = [{left:"0px", backgroundColor:"red"}, {left:"100px", backgroundColor:"blue"}, {left:"200px", backgroundColor:"white"}] as const;
  const frames = [0, 10, 30];
  const options = {easing:[(x: number) => x*x, (x: number) => x], extrapolateRight:"wrap", extrapolateLeft:"wrap"} as const;
  expect(interpolateStyles(35, frames, styles, options)).toEqual(interpolateStyles(5, frames, styles, options));
  expect(interpolateStyles(-10, frames, styles, options)).toEqual(interpolateStyles(20, frames, styles, options));
  expect(interpolateStyles(35, frames, styles, options).left).toBe("25px");
  expect(interpolateStyles(30, frames, styles, options).left).toBe("200px");
  expect(interpolateStyles(60, frames, styles, options).left).toBe("0px");
});
