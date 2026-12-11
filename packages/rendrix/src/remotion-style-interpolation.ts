import type { CSSProperties } from "react";
import { interpolateColors, wrapInput, type Extrapolation } from "./interpolation";

type Style = CSSProperties & { [property: `--${string}`]: string | number | undefined };
type Easing = (fraction: number) => number;
type Options = {
  easing?: Easing | readonly Easing[];
  extrapolateLeft?: Extrapolation;
  extrapolateRight?: Extrapolation;
  posterize?: number;
};

type StyleValue = string | number | undefined;
type Unit = { n: number; suffix: string };
const cssUnits = /^(-?(?:\d+\.?\d*|\.\d+))(%|px|em|rem|vh|vw|vmin|vmax|ch|pt|cm|mm|in|deg|rad|turn|grad)?$/i;
const transforms = /^(matrix|translate|translateX|translateY|rotate|rotateX|rotateY|rotateZ|scale|scaleX|scaleY|skew|skewX|skewY)\(([^()]*)\)$/;
const modes = ["extend", "clamp", "identity", "wrap"];

function unit(value: StyleValue): Unit | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? { n: value, suffix: "" } : undefined;
  if (typeof value !== "string") return undefined;
  const match = cssUnits.exec(value);
  return match && Number.isFinite(Number(match[1])) ? { n: Number(match[1]), suffix: match[2] ?? "" } : undefined;
}

function color(value: string): boolean {
  // Keep CSS Color 4 syntaxes out of this compatibility subset. Legacy
  // comma-separated rgb/hsl, hex and named CSS colors use the shared mixer.
  return /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([^()]*,[^()]*\))$/i.test(value) &&
    Bun.color(value, "{rgba}") !== null;
}

function parts(value: string): string[] {
  // The complex subset has no nested calls. Preserve spaces inside the
  // recognized transform or color functions so they can be parsed separately.
  return value.match(/[^\s/(]+\([^()]*\)|[^\s/()]+|\//g) ?? [];
}

type Segment = {
  start: number;
  end: number;
  frame: number;
  easing?: Easing;
  extrapolation: Extrapolation;
};

function mixNumber(a: Unit, b: Unit, segment: Segment, left: StyleValue, right: StyleValue): number | string {
  if (a.suffix !== b.suffix && a.n !== 0 && b.n !== 0) {
    throw new TypeError(`Style units must match: ${left} and ${right}`);
  }
  const {start, end, frame, easing, extrapolation} = segment;
  const bounded = extrapolation === "clamp" ? Math.min(end, Math.max(start, frame)) : frame;
  const progress = (bounded - start) / (end - start);
  const result = extrapolation === "identity" ? frame :
    a.n === b.n ? a.n : a.n + (b.n - a.n) * (easing?.(progress) ?? progress);
  const suffix = a.suffix || b.suffix;
  return suffix ? `${result}${suffix}` : result;
}

function mixPart(a: string, b: string, segment: Segment): string | number {
  const aa = unit(a), bb = unit(b);
  if (aa && bb) return mixNumber(aa, bb, segment, a, b);
  if (color(a) && color(b)) {
    return interpolateColors(segment.frame, [segment.start, segment.end], [a, b], {easing: segment.easing});
  }
  const x = transforms.exec(a), y = transforms.exec(b);
  if (x && y && x[1] === y[1]) {
    const from = x[2].split(",").map(v => v.trim());
    const to = y[2].split(",").map(v => v.trim());
    if (from.length <= to.length && from.every(v => unit(v)) && to.every(v => unit(v))) {
      const args = from.map((value, i) => mixNumber(unit(value)!, unit(to[i])!, segment, value, to[i]));
      return `${x[1]}(${args.join(", ")})`;
    }
  }
  if (a === b) return a;
  throw new TypeError(`Incompatible style values: ${a} and ${b}`);
}

function mixValue(a: StyleValue, b: StyleValue, segment: Segment): StyleValue {
  const aa = unit(a), bb = unit(b);
  if (aa && bb) {
    const mixedTypes = typeof a !== typeof b && (aa.suffix !== "" || bb.suffix !== "");
    if (!mixedTypes || aa.n === 0 || bb.n === 0) return mixNumber(aa, bb, segment, a, b);
  }
  if (typeof a === "string" && typeof b === "string") {
    const ap = parts(a), bp = parts(b);
    const unsupported = /[()]/.test(a.replace(/[^\s/(]+\([^()]*\)/g, "")) ||
      /[()]/.test(b.replace(/[^\s/(]+\([^()]*\)/g, ""));
    if (ap.length !== 0 && ap.length === bp.length && !unsupported) {
      const result = ap.map((value, i) => mixPart(value, bp[i], segment));
      return result.length === 1 ? result[0] : result.join(" ");
    }
  }
  if (a === b) return a;
  throw new TypeError(`Incompatible style values: ${a} and ${b}`);
}

/** Interpolate native CSS styles without a browser or the Remotion runtime. */
export function interpolateStyles(input: number, inputRange: readonly number[],
  outputStylesRange: readonly Style[], options: Options = {}): Style {
  if (!Number.isFinite(input) || inputRange.length < 2 || inputRange.length !== outputStylesRange.length ||
      inputRange.some((n, i) => !Number.isFinite(n) || (i > 0 && n <= inputRange[i - 1]))) {
    throw new Error("Style interpolation requires finite input and matching, strictly increasing ranges");
  }
  const {easing, posterize, extrapolateLeft = "extend", extrapolateRight = "extend"} = options;
  if (!modes.includes(extrapolateLeft) || !modes.includes(extrapolateRight)) {
    throw new Error("Invalid style interpolation extrapolation mode");
  }
  if (easing !== undefined && typeof easing !== "function" && easing.length !== inputRange.length - 1) {
    throw new Error("Style interpolation needs one easing function per segment");
  }
  if (posterize !== undefined) {
    if (!Number.isFinite(posterize) || posterize <= 0) throw new Error("posterize must be a positive finite number");
    input = Math.floor(input / posterize) * posterize;
  }
  const last = inputRange.length - 1;
  input = wrapInput(input, inputRange[0], inputRange[last], extrapolateLeft, extrapolateRight);
  let index = 0;
  while (index < last - 1 && input >= inputRange[index + 1]) index++;
  const extrapolation = input < inputRange[0] ? extrapolateLeft : input > inputRange[last] ? extrapolateRight : "extend";
  const segment: Segment = {
    frame: input, start: inputRange[index], end: inputRange[index + 1], extrapolation,
    easing: typeof easing === "function" ? easing : easing?.[index],
  };
  const left = outputStylesRange[index] as Record<string, StyleValue>;
  const right = outputStylesRange[index + 1] as Record<string, StyleValue>;
  return Object.fromEntries(Object.entries(left).map(([key, value]) => [
    key, Object.hasOwn(right, key) ? mixValue(value, right[key], segment) : value,
  ]));
}
