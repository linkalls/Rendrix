import { parseOkColor } from "./ok-color";

export type Extrapolation = "extend" | "clamp" | "identity" | "wrap";
type InterpolationOutput = "linear" | "perceptual-scale";
type InterpolationOptions = {
  easing?: EasingFunction | readonly EasingFunction[];
  extrapolateLeft?: Extrapolation;
  extrapolateRight?: Extrapolation;
  extrapolate?: Extrapolation;
};
const defaultRemotionInterpolation: InterpolationOptions = { extrapolate: "extend" };

export function interpolate(frame: number, input: readonly number[], output: readonly number[], options: InterpolationOptions = {}) {
  return interpolateRange(frame, input, output, options, false);
}

export function remotionInterpolate(frame: number, input: readonly number[], output: readonly number[],
  options?: InterpolationOptions & { posterize?: number; output?: InterpolationOutput }) {
  // The common default call does not need two temporary option objects.
  if (options == null) return interpolateRange(frame, input, output, defaultRemotionInterpolation, true);
  const { posterize, output: outputMode = "linear", ...interpolation } = options;
  if (outputMode !== "linear" && outputMode !== "perceptual-scale") {
    throw new Error("Invalid interpolation output mode");
  }
  if (posterize !== undefined) {
    if (!Number.isFinite(posterize) || posterize <= 0) throw new Error("posterize must be a positive finite number");
    frame = Math.floor(frame / posterize) * posterize;
  }
  // The rest object already snapshots explicit options. Resolve its default
  // without cloning it again, keeping explicit undefined distinct from omission.
  const extrapolation = Object.hasOwn(interpolation, "extrapolate") ? interpolation.extrapolate ?? "clamp" : "extend";
  return interpolateRange(frame, input, output, interpolation, true, outputMode, extrapolation);
}

// Apply wrapping against the entire clock before choosing an easing segment.
export function wrapInput(frame: number, min: number, max: number, left: Extrapolation, right: Extrapolation): number {
  if (!(frame < min && left === "wrap") && !(frame > max && right === "wrap")) return frame;
  const width = max - min;
  const distance = frame - min;
  if (!Number.isFinite(width) || !Number.isFinite(distance) || width <= 0) {
    throw new Error("Cannot wrap a non-finite interpolation range or input");
  }
  const offset = distance % width;
  return min + (offset < 0 ? offset + width : offset);
}

function validExtrapolation(mode: Extrapolation): boolean {
  return mode === "clamp" || mode === "extend" || mode === "identity" || mode === "wrap";
}

const standardArrayIterator = Array.prototype[Symbol.iterator];

function hasSegmentEasing(easing: readonly EasingFunction[], segments: number): boolean {
  if (!Array.isArray(easing) || easing.length !== segments) return false;
  const iterator = easing[Symbol.iterator];
  if (iterator !== standardArrayIterator) {
    // Preserve custom iteration (and array-like behavior if iteration was disabled).
    const curves = iterator == null
      ? Array.from({ length: easing.length }, (_, i) => easing[i])
      : Array.from({ [Symbol.iterator]: () => Reflect.apply(iterator, easing, []) });
    return curves.every(curve => typeof curve === "function");
  }
  // This reads every slot like Array.from(), including holes, without the copy.
  let valid = true;
  for (let i = 0; i < easing.length; i++) {
    if (typeof easing[i] !== "function") valid = false;
  }
  return valid;
}

function interpolateRange(frame: number, input: readonly number[], output: readonly number[],
  options: InterpolationOptions, easeEndpoints: boolean, outputMode: InterpolationOutput = "linear",
  scopedExtrapolation?: Extrapolation) {
  if (!Number.isFinite(frame) || input.length < (easeEndpoints ? 1 : 2) || input.length !== output.length ||
    input.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= input[i - 1])) ||
    output.some(x => !Number.isFinite(x))) throw new Error("Interpolation requires finite, matching ranges and increasing input");
  const left = options.extrapolateLeft ?? scopedExtrapolation ?? options.extrapolate ?? "clamp";
  const right = options.extrapolateRight ?? scopedExtrapolation ?? options.extrapolate ?? "clamp";
  if (!validExtrapolation(left) || !validExtrapolation(right))
    throw new Error("Invalid interpolation extrapolation mode");
  const last = input.length - 1;
  const easing = options.easing;
  if (easing !== undefined && typeof easing !== "function" &&
      !hasSegmentEasing(easing, last)) {
    throw new Error("Interpolation needs one easing function per segment");
  }
  if (last === 0) return output[0];
  frame = wrapInput(frame, input[0], input[last], left, right);
  if (frame < input[0]) {
    if (left === "identity") return frame;
    if (left === "clamp") frame = input[0];
  }
  const outsideRight = frame > input[last];
  if (!easeEndpoints && outsideRight) {
    if (right === "identity") return frame;
    if (right === "clamp") frame = input[last];
  }
  if (!easeEndpoints) {
    if (frame === input[0]) return output[0];
    if (frame === input[last]) return output[last];
  }
  let index = 0;
  while (index < last - 1 && frame > input[index + 1]) index++;
  const curve = typeof easing === "function" ? easing : easing?.[index];
  const local = outsideRight && right === "clamp" && curve?.remotionShouldExtendRight !== true
    ? input[last] : frame;
  let result = easeEndpoints && outsideRight && right === "identity"
    ? frame : sampleSegment(local, input, output, index, curve, outputMode, easeEndpoints);
  if (easeEndpoints && easing !== undefined && index > 0 &&
      (typeof easing !== "function" || easing.remotionShouldExtendRight === true)) {
    // A spring from an earlier segment can still be oscillating after its endpoint.
    // Its residual is measured against that segment's destination, not the current one.
    for (let i = 0; i < index; i++) {
      const previous = typeof easing === "function" ? easing : easing[i];
      if (previous?.remotionShouldExtendRight === true && frame > input[i + 1]) {
        result += sampleSegment(frame, input, output, i, previous, outputMode, true) - output[i + 1];
      }
    }
  }
  return result;
}

function sampleSegment(frame: number, input: readonly number[], output: readonly number[],
  index: number, curve: EasingFunction | undefined, outputMode: InterpolationOutput, easeEndpoints: boolean) {
  const start = output[index], end = output[index + 1];
  if (easeEndpoints && start === end) return start;
  const t = (frame - input[index]) / (input[index + 1] - input[index]);
  const progress = curve?.(t) ?? t;
  if (outputMode === "perceptual-scale") {
    // Interpolate the signed visible area, then convert back to CSS scale.
    const startArea = start * Math.abs(start), endArea = end * Math.abs(end);
    const area = startArea + (endArea - startArea) * progress;
    return Math.sign(area) * Math.sqrt(Math.abs(area));
  }
  return start + (end - start) * progress;
}

type EasingFunction = ((progress: number) => number) & { readonly remotionShouldExtendRight?: boolean };
type ColorInterpolationOptions = {
  easing?: EasingFunction | readonly EasingFunction[];
  posterize?: number;
};

const defaultColorInterpolation: ColorInterpolationOptions = {};
const arrayMap = Array.prototype.map;
type RGBA = { r: number; g: number; b: number; a: number };
const colorCache = new Map<string, RGBA>();
const colorCacheLimit = 256;
const colorCacheKeyLimit = 128;
const colorCacheResetMisses = 4096;
let colorCacheMisses = 0;
function cssColor(value: string): RGBA {
  // Key by color string rather than stop-array identity: callers often build
  // new arrays each frame, and may also mutate and reuse one array.
  const cached = colorCache.get(value);
  if (cached !== undefined) return cached;
  let parsed: RGBA;
  if (/^\s*okl(?:ab|ch)\(/i.test(value)) {
    // Bun can gamut-map saturated OK colors or reject their numeric lightness.
    // The scoped API needs endpoint clipping and the reference 8-bit alpha.
    const color = parseOkColor(value);
    if (!color) throw new Error(`Unsupported interpolation color: ${value}. Invalid OKLab/OKLCH coordinates.`);
    parsed = color;
  } else {
    const color = Bun.color(value, "{rgba}");
    if (!color || typeof color !== "object") {
      throw new Error(`Unsupported interpolation color: ${value}. Use hex, CSS names, rgb(a), hsl(a), oklab, or oklch.`);
    }
    // Bun returns alpha as a float from an 8-bit channel. Recover the exact
    // byte before interpolating so float32 quantization cannot skew midpoints.
    parsed = { r: color.r, g: color.g, b: color.b, a: Math.round(color.a * 255) };
  }
  if (value.length <= colorCacheKeyLimit) {
    // Once full, don't evict on every miss: generated colors may never
    // repeat. A later miss-heavy interval lets a new scene seed the cache.
    if (colorCache.size === colorCacheLimit && ++colorCacheMisses === colorCacheResetMisses) {
      colorCache.clear();
      colorCacheMisses = 0;
    }
    if (colorCache.size < colorCacheLimit) colorCache.set(value, parsed);
  }
  return parsed;
}

/** Remotion-compatible color stops for Bun-hosted, scoped compositions. */
export function interpolateColors(
  frame: number, input: readonly number[], output: readonly string[], options = defaultColorInterpolation,
): string {
  if (!Number.isFinite(frame) || input.length === 0 || input.length !== output.length ||
      input.some((value, i) => !Number.isFinite(value) || (i > 0 && value <= input[i - 1]!))) {
    throw new Error("Color interpolation requires finite, matching ranges and increasing input");
  }
  const { easing, posterize } = options;
  if (posterize !== undefined) {
    if (!Number.isFinite(posterize) || posterize <= 0) throw new Error("posterize must be a positive finite number");
    frame = Math.floor(frame / posterize) * posterize;
  }
  if (easing && typeof easing !== "function" && easing.length !== input.length - 1) {
    throw new Error("Color interpolation needs one easing function per segment");
  }
  const format = (r: number, g: number, b: number, a: number) =>
    `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a / 255 * 1000) / 1000})`;
  // Two endpoints need no temporary array of parsed colors. Leave the
  // full mapping path intact for sparse stops and customized arrays.
  const pair = input.length === 2 && output.length === 2 && output.map === arrayMap &&
    output.constructor === Array && 0 in output && 1 in output;
  const from = pair ? cssColor(output[0]!) : undefined;
  const to = pair ? cssColor(output[1]!) : undefined;
  const stops = pair ? undefined : output.map(cssColor);
  if (stops?.length === 1) {
    const { r, g, b, a } = stops[0]!;
    return format(r, g, b, a);
  }
  const hasTail = typeof easing === "function" ? easing.remotionShouldExtendRight === true
    : easing?.some(curve => curve?.remotionShouldExtendRight === true) ?? false;
  if (hasTail) {
    // Only spring tails need the full keyframe calculation. Keep the common
    // cached-color paths below, and use the original clock only for marked easing.
    const palette = stops ?? [from!, to!];
    const sample = (channel: (color: RGBA) => number) => remotionInterpolate(
      frame, input, palette.map(channel), { easing, extrapolateLeft: "clamp", extrapolateRight: "clamp" },
    );
    const r = Math.round(sample(c => c.r));
    const g = Math.round(sample(c => c.g));
    const b = Math.round(sample(c => c.b));
    const a = Number(sample(c => c.a / 255).toFixed(3));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  const last = input.length - 1;
  const bounded = Math.max(input[0]!, Math.min(frame, input[last]!));
  let i = 0;
  while (i < last - 1 && bounded > input[i + 1]!) i++;
  const linear = (bounded - input[i]!) / (input[i + 1]! - input[i]!);
  const progress = (typeof easing === "function" ? easing : easing?.[i])?.(linear) ?? linear;
  const l = from ?? stops![i]!, r = to ?? stops![i + 1]!;
  const mix = (from: number, to: number) => from === to ? from : from + (to - from) * progress;
  return format(mix(l.r, r.r), mix(l.g, r.g), mix(l.b, r.b), mix(l.a, r.a));
}
