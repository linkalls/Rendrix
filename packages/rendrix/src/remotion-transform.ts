// These helpers generate CSS; the renderer still determines which CSS units
// and transforms it can paint. X/Y rotations paint onto a flat plane only.
type Angle = "deg" | "grad" | "rad" | "turn";
type Length = "px" | "%" | "em" | "rem" | "pt" | "cap" | "ch" | "ex" | "ic" | "lh" | "rlh"
  | "vmax" | "vmin" | "vb" | "vi" | "vh" | "vw" | "cqw" | "cqh" | "cqi" | "cqb" | "cqmin" | "cqmax"
  | "cm" | "mm" | "Q" | "in" | "pc";
type LengthValue = number | `${number}${Length}`;
type AngleValue = number | `${number}${Angle}`;
const cssLength = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:px|%|em|rem|pt|cap|ch|ex|ic|lh|rlh|vmax|vmin|vb|vi|vh|vw|cqw|cqh|cqi|cqb|cqmin|cqmax|cm|mm|Q|in|pc)$/i;
const cssAngle = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:deg|grad|rad|turn)$/i;

function finite(api: string, value: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(`${api} expects a finite number`);
  return value;
}

function dimension(api: string, value: LengthValue | AngleValue, unit: Length | Angle, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value) ? value : `${finite(api, value as number)}${unit}`;
}

export const makeTransform = (transforms: readonly string[]) => transforms.join(" ");
export const translateX = (value: LengthValue, unit: Length = "px") => `translateX(${dimension("translateX", value, unit, cssLength)})`;
export const translateY = (value: LengthValue, unit: Length = "px") => `translateY(${dimension("translateY", value, unit, cssLength)})`;
// Paired transforms accept two numbers, two pre-unitized strings, or
// two explicit number/unit pairs. A single skew uses its angle on both axes.
type AxisPair<Unit extends string, Value extends number | string> =
  [value: Value] | [x: number, y: number] | [x: Extract<Value, string>, y: Extract<Value, string>] |
  [value: number, unit: Unit] | [x: number, xUnit: Unit, y: number, yUnit: Unit];

function pair(api: string, args: AxisPair<Length | Angle, LengthValue | AngleValue>,
  unit: Length | Angle, pattern: RegExp): [string, string?] {
  const format = (value: LengthValue | AngleValue, explicitUnit?: Length | Angle) => {
    if (explicitUnit === undefined) return dimension(api, value, unit, pattern);
    const typed = `${finite(api, value as number)}${explicitUnit}`;
    if (!pattern.test(typed)) throw new TypeError(`${api} received an invalid unit`);
    return typed;
  };
  if (args.length === 4) return [format(args[0], args[1]), format(args[2], args[3])];
  if (args.length === 1) return [format(args[0])];
  if (args.length !== 2) throw new TypeError(`${api} received an unsupported axis pair`);
  const [x, y] = args;
  if (typeof x === "number" && typeof y === "string") return [format(x, y as Length | Angle)];
  if (typeof x === typeof y) return [format(x), format(y as LengthValue | AngleValue)];
  throw new TypeError(`${api} received an unsupported axis pair`);
}

export function translate(...args: AxisPair<Length, LengthValue>) {
  return `translate(${pair("translate", args, "px", cssLength).join(", ")})`;
}

export function skew(...args: AxisPair<Angle, AngleValue>) {
  const [x, y = x] = pair("skew", args, "deg", cssAngle);
  return `skew(${x}, ${y})`;
}
export const skewX = (value: AngleValue, unit: Angle = "deg") => `skewX(${dimension("skewX", value, unit, cssAngle)})`;
export const skewY = (value: AngleValue, unit: Angle = "deg") => `skewY(${dimension("skewY", value, unit, cssAngle)})`;
export const rotate = (value: AngleValue, unit: Angle = "deg") => `rotate(${dimension("rotate", value, unit, cssAngle)})`;
export const rotateX = (value: AngleValue, unit: Angle = "deg") => `rotateX(${dimension("rotateX", value, unit, cssAngle)})`;
export const rotateY = (value: AngleValue, unit: Angle = "deg") => `rotateY(${dimension("rotateY", value, unit, cssAngle)})`;
export const rotateZ = (value: AngleValue, unit: Angle = "deg") => `rotateZ(${dimension("rotateZ", value, unit, cssAngle)})`;
export const scale = (x: number, y = x) => `scale(${finite("scale", x)}, ${finite("scale", y)})`;
export const scaleX = (x: number) => `scaleX(${finite("scaleX", x)})`;
export const scaleY = (y: number) => `scaleY(${finite("scaleY", y)})`;
export const matrix = (a: number, b: number, c: number, d: number, x: number, y: number) =>
  `matrix(${[a, b, c, d, x, y].map(value => finite("matrix", value)).join(", ")})`;

export { interpolateStyles } from "./remotion-style-interpolation";
