import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { interpolateStyles, makeTransform, matrix, rotate, rotateX, rotateY, rotateZ, scale, scaleX, scaleY, skew, skewX, skewY, translate, translateX, translateY } from "../packages/rendrix/src/remotion-transform";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { listCompositions, render } from "../packages/rendrix/src/render";

test("2D CSS transform helpers retain units, defaults and composition order", () => {
  expect(makeTransform([translateX(12), translateY("-10%"), rotate(0.5, "turn"), scale(2)])).toBe(
    "translateX(12px) translateY(-10%) rotate(0.5turn) scale(2, 2)",
  );
  expect(makeTransform([])).toBe("");
  expect(matrix(1, 0, 0, 1, 12, -4)).toBe("matrix(1, 0, 0, 1, 12, -4)");
  expect(rotate("15rad")).toBe("rotate(15rad)");
  expect([rotateX(60), rotateY("0.5turn"), rotateZ(1, "rad")]).toEqual(["rotateX(60deg)", "rotateY(0.5turn)", "rotateZ(1rad)"]);
  expect(interpolateStyles(1, [0, 2], [{transform: rotateY(0)}, {transform: rotateY(120)}]).transform).toBe("rotateY(60deg)");
  expect(scaleX(0) + scaleY(-0.5)).toBe("scaleX(0)scaleY(-0.5)");
  expect(() => translateY(Infinity)).toThrow(TypeError);
  expect(() => rotate("invalid" as never)).toThrow(TypeError);
});

test("paired 2D transforms preserve CSS output and one-angle skew behavior", () => {
  expect([translate(10), translate("12rem"), translate(10, 20), translate(10, "%"),
    translate(0, "%", 10, "%"), translate("10px", "30%")]).toEqual([
    "translate(10px)", "translate(12rem)", "translate(10px, 20px)", "translate(10%)",
    "translate(0%, 10%)", "translate(10px, 30%)",
  ]);
  expect([skew(45), skew(45, 0), skew(1, "rad"), skew(1, "rad", 8, "grad"),
    skew("1rad", "8grad"), skewX("2turn"), skewY(-45)]).toEqual([
    "skew(45deg, 45deg)", "skew(45deg, 0deg)", "skew(1rad, 1rad)", "skew(1rad, 8grad)",
    "skew(1rad, 8grad)", "skewX(2turn)", "skewY(-45deg)",
  ]);
  expect(() => translate(Infinity)).toThrow(TypeError);
  expect(() => skew(2, "px" as never)).toThrow(TypeError);
});

test("Remotion entry can migrate paired translation and skew without edits", async () => {
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/axis-transforms.jsx", import.meta.url));
  expect((await checkCompatibility(input)).issues).toEqual([]);
  expect((await listCompositions(input, {remotionEntry: true}))[0].id).toBe("Axes");
  if (!process.env.RENDRIX_ENGINE) return;
  const dir = await mkdtemp(join(tmpdir(), "rendrix-axis-transform-"));
  try {
    const rawFrames = join(dir, "axes.rgba");
    await render({input, out: join(dir, "axes.mp4"), rawFrames, remotionEntry: true, renderer: "cpu"});
    const bytes = await readFile(rawFrames);
    expect(bytes.length).toBe(3 * 32 * 32 * 4);
    const red = (frame: number, x: number, y: number) => bytes[(frame * 32 * 32 + y * 32 + x) * 4];
    // Well inside the shapes, away from renderer-specific antialiasing edges.
    expect([red(0, 15, 17), red(1, 15, 17), red(1, 23, 17), red(2, 17, 9)]).toEqual([255, 0, 255, 255]);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 25_000);

test("flat X/Y/Z rotations paint the scoped scene, not an untransformed card", async () => {
  const input = fileURLToPath(new URL("./fixtures/remotion-scope/flat-axis-rotation.jsx", import.meta.url));
  expect((await checkCompatibility(input)).issues).toEqual([]);
  expect((await listCompositions(input, {remotionEntry: true}))[0].id).toBe("FlatAxis");
  if (!process.env.RENDRIX_ENGINE) return;
  const dir = await mkdtemp(join(tmpdir(), "rendrix-flat-axis-"));
  try {
    const rawFrames = join(dir, "card.rgba");
    await render({input, out: join(dir, "card.mp4"), rawFrames, remotionEntry: true, renderer: "cpu"});
    const bytes = await readFile(rawFrames);
    expect(bytes.length).toBe(7 * 160 * 96 * 4);
    const at = (frame: number, x: number, y: number) =>
      [...bytes.subarray(((frame * 96 + y) * 160 + x) * 4, ((frame * 96 + y) * 160 + x) * 4 + 4)];
    const red = [255, 0, 0, 255], blue = [0, 0, 255, 255], black = [0, 0, 0, 255];
    expect([at(0, 40, 36), at(0, 80, 36)]).toEqual([red, blue]);
    expect([at(1, 40, 36), at(1, 60, 36), at(1, 90, 36), at(1, 112, 36)])
      .toEqual([black, red, blue, black]); // Y60 shrinks around the middle.
    expect([at(2, 40, 36), at(2, 40, 58)]).toEqual([red, black]); // X60 around the top.
    expect([at(3, 40, 36), at(3, 116, 36)]).toEqual([blue, red]); // mirrored rear.
    expect([at(4, 58, 36), at(4, 82, 36), at(4, 109, 36)]).toEqual([red, blue, black]);
    expect([at(5, 40, 36), at(5, 83, 36), at(5, 116, 36)]).toEqual([black, black, black]);
    expect([at(6, 80, 10), at(6, 80, 58), at(6, 42, 45)]).toEqual([red, blue, black]);
    for (let frame = 0; frame < 7; frame++) expect(at(frame, 2, 2)).toEqual([0, 255, 0, 255]);
    console.log("Flat CSS axis rotations: 7 CPU export frames with origin, mirroring and edge-on checks");
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 25_000);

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
    await Bun.write(unsupported, 'import {perspective} from "@remotion/animation-utils";');
    expect((await checkCompatibility(unsupported)).issues.map(({api}) => api)).toEqual([
      "@remotion/animation-utils:perspective",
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
