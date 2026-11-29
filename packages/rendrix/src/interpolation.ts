type Extrapolation = "extend" | "clamp" | "identity";
type InterpolationOptions = {
  easing?: (t: number) => number;
  extrapolateLeft?: Extrapolation;
  extrapolateRight?: Extrapolation;
  extrapolate?: Extrapolation;
};
export function interpolate(frame: number, input: readonly number[], output: readonly number[], options: InterpolationOptions = {}) {
  return interpolateRange(frame, input, output, options, false);
}

export function remotionInterpolate(frame: number, input: readonly number[], output: readonly number[],
  options?: InterpolationOptions & { posterize?: number }) {
  const { posterize, ...interpolation } = options ?? {};
  if (posterize !== undefined) {
    if (!Number.isFinite(posterize) || posterize <= 0) throw new Error("posterize must be a positive finite number");
    frame = Math.floor(frame / posterize) * posterize;
  }
  return interpolateRange(frame, input, output, { extrapolate: "extend", ...interpolation }, true);
}

function interpolateRange(frame: number, input: readonly number[], output: readonly number[],
  options: InterpolationOptions, easeEndpoints: boolean) {
  if (!Number.isFinite(frame) || input.length < 2 || input.length !== output.length ||
    input.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= input[i - 1])) ||
    output.some(x => !Number.isFinite(x))) throw new Error("Interpolation requires finite, matching ranges and increasing input");
  const left = options.extrapolateLeft ?? options.extrapolate ?? "clamp";
  const right = options.extrapolateRight ?? options.extrapolate ?? "clamp";
  if (![left, right].every(mode => ["clamp", "extend", "identity"].includes(mode)))
    throw new Error("Invalid interpolation extrapolation mode");
  const last = input.length - 1;
  if (frame < input[0]) {
    if (left === "identity") return frame;
    if (left === "clamp") frame = input[0];
  }
  if (frame > input[last]) {
    if (right === "identity") return frame;
    if (right === "clamp") frame = input[last];
  }
  if (!easeEndpoints) {
    if (frame === input[0]) return output[0];
    if (frame === input[last]) return output[last];
  }
  let index = 0;
  while (index < last - 1 && frame > input[index + 1]) index++;
  if (easeEndpoints && output[index] === output[index + 1]) return output[index];
  const t = (frame - input[index]) / (input[index + 1] - input[index]);
  return output[index] + (output[index + 1] - output[index]) * (options.easing?.(t) ?? t);
}
