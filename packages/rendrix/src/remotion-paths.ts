import { svgPathProperties } from "svg-path-properties";
import { SVGPathData, SVGPathDataTransformer } from "svg-pathdata";
import { wrapInput } from "./interpolation";

type PathVector = { x: number; y: number };
type PathBox = { x1: number; y1: number; x2: number; y2: number; width: number; height: number; viewBox: string };
type PathMetrics = { geometry: InstanceType<typeof svgPathProperties>; length: number; canonical: string; bounds?: PathBox };
const paths = new Map<string, PathMetrics>();
const cacheSize = 32;
const maxCachedPathLength = 4096;

type PathCommand = ReturnType<typeof SVGPathData.parse>[number];

function requireFiniteCommands(commands: readonly PathCommand[]) {
  for (const command of commands) {
    if (Object.values(command).some(value => typeof value === "number" && !Number.isFinite(value))) {
      throw new Error("SVG path coordinates must be finite");
    }
  }
}

function readPath(path: string): PathCommand[] {
  if (typeof path !== "string" || !path.trim()) throw new Error("No SVG path provided");
  // Use the SVG parser, which also handles adjacent arc flags and
  // implicit line commands after an initial moveto.
  const commands = SVGPathData.parse(path);
  if (commands[0]?.type !== SVGPathData.MOVE_TO) throw new Error("SVG path must start with a move command");
  requireFiniteCommands(commands);
  return commands;
}

function drawingCommand(command: PathCommand): PathCommand {
  if (command.type !== SVGPathData.ARC) return command;
  // SVG treats a zero-radius elliptical arc as a line to the endpoint.
  const { rX, rY, x, y, relative } = command;
  return rX === 0 || rY === 0 ? { type: SVGPathData.LINE_TO, x, y, relative }
    : { ...command, rX: Math.abs(rX), rY: Math.abs(rY) };
}

function pathMetrics(path: string): PathMetrics {
  const found = paths.get(path);
  if (found) return found;

  const commands = readPath(path);
  const canonical = SVGPathData.encode(commands.map(drawingCommand));
  let geometry = new svgPathProperties(canonical);
  let length = geometry.getTotalLength();
  if (!Number.isFinite(length) && commands.some(command => command.type === SVGPathData.ARC)) {
    // A radius correction at a semicircle can lose a few ulps in the
    // geometry library. Its cubic representation remains measurable.
    geometry = new svgPathProperties(new SVGPathData(canonical).aToC().encode());
    length = geometry.getTotalLength();
  }
  if (!Number.isFinite(length) || length < 0) throw new Error("Could not measure a finite SVG path length");
  const entry = { geometry, length, canonical };
  // Reuse constant paths across frames, but never retain unbounded input.
  if (path.length <= maxCachedPathLength) {
    if (paths.size === cacheSize) paths.delete(paths.keys().next().value!);
    paths.set(path, entry);
  }
  return entry;
}

export function getLength(path: string): number {
  return pathMetrics(path).length;
}

function geometryAtDistance(path: string, distance: number) {
  if (!Number.isFinite(distance) || distance < 0) throw new Error("Path distance must be finite and nonnegative");
  const { geometry, length } = pathMetrics(path);
  return distance > length ? null : geometry;
}

export function getPointAtLength(path: string, distance: number): PathVector | null {
  const geometry = geometryAtDistance(path, distance);
  if (!geometry) return null;
  const point = geometry.getPointAtLength(distance);
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Could not measure a finite SVG path point");
  return point;
}

export function getTangentAtLength(path: string, distance: number): PathVector | null {
  const geometry = geometryAtDistance(path, distance);
  if (!geometry) return null;
  const tangent = geometry.getTangentAtLength(distance);
  // A degenerate segment/cusp can have no direction. Do not put NaN in
  // SVG transforms; like a move-only subpath, report a zero vector.
  if (!Number.isFinite(tangent.x) || !Number.isFinite(tangent.y)) return { x: 0, y: 0 };
  return tangent;
}

export function getBoundingBox(path: string): PathBox {
  const metrics = pathMetrics(path);
  if (metrics.bounds) return { ...metrics.bounds };

  const absolute = new SVGPathData(metrics.canonical).toAbs();
  const { minX, minY, maxX, maxY } = absolute.getBounds();
  let [x1, y1, x2, y2] = [minX, minY, maxX, maxY];
  // A move-only point can still belong to the authored viewBox, e.g. a
  // leading or trailing move with no stroke. Include it separately.
  for (const command of absolute.commands) {
    if (command.type !== SVGPathData.MOVE_TO) continue;
    const { x, y } = command;
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x);
    y2 = Math.max(y2, y);
  }
  const width = x2 - x1;
  const height = y2 - y1;
  if (![x1, y1, x2, y2, width, height].every(Number.isFinite)) throw new Error("Could not measure finite SVG path bounds");
  const bounds = { x1, y1, x2, y2, width, height, viewBox: `${x1} ${y1} ${width} ${height}` };
  metrics.bounds = bounds;
  return { ...bounds };
}

export function evolvePath(progress: number, path: string): { strokeDasharray: string; strokeDashoffset: number } {
  if (!Number.isFinite(progress)) throw new Error("Path progress must be finite");
  const length = getLength(path);
  // At exactly zero, put both neighboring dashes beyond the stroke ends so
  // even round/square line caps do not draw a start/end dot.
  const dash = progress === 0 ? length * 1.5 : length;
  const strokeDashoffset = progress === 0 ? dash : length - progress * length;
  if (!Number.isFinite(dash) || !Number.isFinite(strokeDashoffset)) throw new Error("SVG stroke progress exceeds finite range");
  return { strokeDasharray: `${dash} ${dash}`, strokeDashoffset };
}

function finiteTransform(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("SVG path transform coordinates must be finite");
}

function encodeTransform(result: SVGPathData): string {
  requireFiniteCommands(result.commands);
  return result.encode();
}

export function translatePath(path: string, x: number, y: number): string {
  finiteTransform(x, y);
  return encodeTransform(new SVGPathData(readPath(path)).translate(x, y));
}

export function resetPath(path: string): string {
  const { x1, y1 } = getBoundingBox(path);
  return translatePath(path, -x1, -y1);
}

export function centerPath(path: string, target: PathVector = { x: 0, y: 0 }): string {
  finiteTransform(target?.x, target?.y);
  const { x1, y1, width, height } = getBoundingBox(path);
  return translatePath(path, target.x - (x1 + width / 2), target.y - (y1 + height / 2));
}

export function scalePath(path: string, xScale: number, yScale: number): string {
  finiteTransform(xScale, yScale);
  const { x1, y1 } = getBoundingBox(path);
  const transform = new SVGPathData(readPath(path).map(drawingCommand));
  // An arc collapsed to an axis can overshoot both endpoints. Convert
  // these singular projections to Béziers so those excursions survive.
  // For the usual nonsingular case retain the actual elliptical arcs.
  if (xScale === 0 || yScale === 0) {
    // Expand smooth commands before changing their predecessors. A
    // same-endpoint arc is a no-op, not a full ellipse; skip it before
    // invoking the cubic converter (which expects a nonzero sweep).
    transform.toAbs().normalizeST();
    let x = 0, y = 0, startX = 0, startY = 0;
    transform.transform(command => {
      if (command.type === SVGPathData.CLOSE_PATH) {
        x = startX;
        y = startY;
        return command;
      }
      if (command.type === SVGPathData.ARC && command.x === x && command.y === y) return [];
      if ("x" in command) x = command.x;
      if ("y" in command) y = command.y;
      if (command.type === SVGPathData.MOVE_TO) {
        startX = x;
        startY = y;
      }
      return command;
    }).aToC();
  }
  return encodeTransform(transform.translate(-x1, -y1).scale(xScale, yScale).translate(x1, y1));
}

function printPathCommand(command: PathCommand): string {
  if (command.type === SVGPathData.CLOSE_PATH) return "Z";
  let letter: string;
  let values: number[];
  switch (command.type) {
    case SVGPathData.MOVE_TO: letter = "M"; values = [command.x, command.y]; break;
    case SVGPathData.LINE_TO: letter = "L"; values = [command.x, command.y]; break;
    case SVGPathData.HORIZ_LINE_TO: letter = "H"; values = [command.x]; break;
    case SVGPathData.VERT_LINE_TO: letter = "V"; values = [command.y]; break;
    case SVGPathData.QUAD_TO: letter = "Q"; values = [command.x1, command.y1, command.x, command.y]; break;
    case SVGPathData.SMOOTH_QUAD_TO: letter = "T"; values = [command.x, command.y]; break;
    case SVGPathData.CURVE_TO: letter = "C"; values = [
      command.x1, command.y1, command.x2, command.y2, command.x, command.y,
    ]; break;
    case SVGPathData.SMOOTH_CURVE_TO: letter = "S"; values = [command.x2, command.y2, command.x, command.y]; break;
    case SVGPathData.ARC: letter = "A"; values = [
      command.rX, command.rY, command.xRot, command.lArcFlag, command.sweepFlag, command.x, command.y,
    ]; break;
  }
  return [command.relative ? letter.toLowerCase() : letter, ...values].join(" ");
}

export function normalizePath(path: string): string {
  const { commands } = new SVGPathData(readPath(path)).toAbs();
  requireFiniteCommands(commands);
  return commands.map(printPathCommand).join(" ");
}

type CubicCommand = Extract<PathCommand, { type: typeof SVGPathData.CURVE_TO }>;
type CutCubic = {
  command: CubicCommand; x: number; y: number;
  velocityX: readonly [number, number, number];
  velocityY: readonly [number, number, number];
  samples: Float64Array;
};
type CutSegment = { text: string; start: number; end: number; x: number; y: number;
  toX: number; toY: number; curve?: CutCubic };
const cutCache = new Map<string, { segments: readonly CutSegment[]; full: string; length: number }>();
const cubicSlices = 32;

// Five-point Gauss-Legendre integration of the Bézier speed within a small
// interval. Each path reuses its cumulative lengths across animation frames.
function cubicArcLength(curve: CutCubic, start: number, end: number): number {
  const middle = (start + end) / 2, half = (end - start) / 2;
  const [ax, bx, cx] = curve.velocityX, [ay, by, cy] = curve.velocityY;
  const speed = (t: number) => {
    const u = 1 - t;
    return Math.hypot(u * u * ax + 2 * u * t * bx + t * t * cx, u * u * ay + 2 * u * t * by + t * t * cy);
  };
  const inner = half * 0.5384693101056831, outer = half * 0.9061798459386640;
  return half * (0.5688888888888889 * speed(middle)
    + 0.4786286704993665 * (speed(middle - inner) + speed(middle + inner))
    + 0.2369268850561891 * (speed(middle - outer) + speed(middle + outer)));
}

function cutCubicProfile(command: CubicCommand, x: number, y: number): CutCubic {
  const curve: CutCubic = {
    command, x, y,
    velocityX: [3 * (command.x1 - x), 3 * (command.x2 - command.x1), 3 * (command.x - command.x2)],
    velocityY: [3 * (command.y1 - y), 3 * (command.y2 - command.y1), 3 * (command.y - command.y2)],
    samples: new Float64Array(cubicSlices + 1),
  };
  for (let i = 0; i < cubicSlices; i++) {
    curve.samples[i + 1] = curve.samples[i]! + cubicArcLength(curve, i / cubicSlices, (i + 1) / cubicSlices);
  }
  return curve;
}

function cutGeometry(path: string) {
  const cached = cutCache.get(path);
  if (cached) return cached;
  if (typeof path === "string" && path.length > 262_144) throw new Error("SVG path is too large to cut");
  const parser = new SVGPathData(readPath(path).map(drawingCommand)).toAbs().normalizeST()
    .transform(SVGPathDataTransformer.NORMALIZE_HVZ(false, true, true, false)).qtToC();
  // Same-endpoint elliptical arcs are no-ops, not closed ellipses.
  let px = 0, py = 0, originX = 0, originY = 0;
  parser.transform(command => {
    if (command.type === SVGPathData.CLOSE_PATH) { px = originX; py = originY; return command; }
    if (command.type === SVGPathData.ARC && command.x === px && command.y === py) return [];
    if ("x" in command) px = command.x;
    if ("y" in command) py = command.y;
    if (command.type === SVGPathData.MOVE_TO) { originX = px; originY = py; }
    return command;
  }).aToC();
  if (parser.commands.length > 4096) throw new Error("Too many segments to cut an SVG path");
  requireFiniteCommands(parser.commands);

  let x = 0, y = 0, moveX = 0, moveY = 0, length = 0;
  const segments = parser.commands.map((command): CutSegment => {
    let toX: number, toY: number, segmentLength: number, curve: CutCubic | undefined;
    if (command.type === SVGPathData.CLOSE_PATH) {
      toX = moveX; toY = moveY;
      segmentLength = Math.hypot(toX - x, toY - y);
    } else if (command.type === SVGPathData.MOVE_TO) {
      moveX = toX = command.x;
      moveY = toY = command.y;
      segmentLength = 0;
    } else if (command.type === SVGPathData.LINE_TO || command.type === SVGPathData.CURVE_TO) {
      toX = command.x; toY = command.y;
      curve = command.type === SVGPathData.CURVE_TO ? cutCubicProfile(command, x, y) : undefined;
      segmentLength = curve ? curve.samples[cubicSlices]! : Math.hypot(toX - x, toY - y);
    } else {
      throw new Error("Could not normalize SVG path for cutting");
    }
    const start = length;
    length += segmentLength;
    if (!Number.isFinite(length)) throw new Error("Could not measure a finite SVG cut length");
    const segment = { text: printPathCommand(command), start, end: length, x, y, toX, toY, curve };
    x = toX; y = toY;
    return segment;
  });
  const geometry = { segments, length, full: segments.map(segment => segment.text).join(" ") };
  if (path.length <= maxCachedPathLength) {
    if (cutCache.size === cacheSize) cutCache.delete(cutCache.keys().next().value!);
    cutCache.set(path, geometry);
  }
  return geometry;
}

function cutLeftCubic(curve: CutCubic, length: number): CubicCommand {
  let low = 0, high = cubicSlices;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (curve.samples[middle]! <= length) low = middle;
    else high = middle;
  }
  const base = low / cubicSlices, target = length - curve.samples[low]!;
  let left = base, right = high / cubicSlices;
  for (let i = 0; i < 17; i++) {
    const middle = (left + right) / 2;
    if (cubicArcLength(curve, base, middle) <= target) left = middle;
    else right = middle;
  }
  const t = (left + right) / 2;
  // De Casteljau at the measured parameter keeps the source curve's initial
  // tangent and shape. Returning a line to the endpoint would not.
  const cut = (a: number, b: number, c: number, d: number) => {
    const ab = a + (b - a) * t, bc = b + (c - b) * t, cd = c + (d - c) * t;
    const abc = ab + (bc - ab) * t, bcd = bc + (cd - bc) * t;
    return [ab, abc, abc + (bcd - abc) * t] as const;
  };
  const command = curve.command;
  const [x1, x2, x] = cut(curve.x, command.x1, command.x2, command.x);
  const [y1, y2, y] = cut(curve.y, command.y1, command.y2, command.y);
  return { ...command, x1, y1, x2, y2, x, y };
}

/** Return the prefix of an SVG path by traveled distance, without joining separate subpaths. */
export function cutPath(path: string, length: number): string {
  if (typeof length !== "number" || Number.isNaN(length)) throw new Error("SVG cut length must be a number");
  const geometry = cutGeometry(path);
  if (length <= 0) return geometry.segments[0]!.text;
  if (length >= geometry.length) return geometry.full;
  const output: string[] = [];
  for (const segment of geometry.segments) {
    if (length <= segment.start && output.length) break;
    if (length >= segment.end) {
      output.push(segment.text);
      continue;
    }
    const remaining = length - segment.start;
    const t = remaining / (segment.end - segment.start);
    const command: PathCommand = segment.curve ? cutLeftCubic(segment.curve, remaining) : {
      type: SVGPathData.LINE_TO, relative: false,
      x: segment.x + (segment.toX - segment.x) * t,
      y: segment.y + (segment.toY - segment.y) * t,
    };
    requireFiniteCommands([command]);
    output.push(printPathCommand(command));
    break;
  }
  return output.join(" ");
}

const morphPaths = new Map<string, readonly PathCommand[]>();

function morphCommands(path: string): readonly PathCommand[] {
  const cached = morphPaths.get(path);
  if (cached) return cached;
  const input = readPath(path);
  if (input.some(command => command.type === SVGPathData.ARC)) {
    throw new Error("SVG path interpolation does not support arcs; convert them to cubic curves first");
  }
  // Preserve CLOSE and preserve degenerate curves: both are part of the
  // authored correspondence, even if a control point lies on the chord.
  const { commands } = new SVGPathData(input).toAbs().normalizeST()
    .transform(SVGPathDataTransformer.NORMALIZE_HVZ(false, true, true, false)).qtToC();
  requireFiniteCommands(commands);
  if (path.length <= maxCachedPathLength) {
    if (morphPaths.size === cacheSize) morphPaths.delete(morphPaths.keys().next().value!);
    morphPaths.set(path, commands);
  }
  return commands;
}

/** Morph corresponding line and Bézier contours, retaining the authored endpoints. */
export function interpolatePath(progress: number, firstPath: string, secondPath: string): string {
  return blendPath(progress, firstPath, secondPath, false);
}

function blendPath(progress: number, firstPath: string, secondPath: string, promoteLines: boolean): string {
  if (!Number.isFinite(progress)) throw new Error("SVG path interpolation progress must be finite");
  if (progress === 0 || progress === 1) {
    const endpoint = progress === 0 ? firstPath : secondPath;
    readPath(endpoint);
    return endpoint;
  }
  const start = morphCommands(firstPath);
  const end = morphCommands(secondPath);
  const mismatch = "SVG path interpolation needs matching contours and line/curve commands";
  if (start.length !== end.length) throw new Error(mismatch);
  const blend = (a: number, b: number) => {
    const result = (1 - progress) * a + progress * b;
    if (!Number.isFinite(result)) throw new Error("SVG path interpolation exceeded finite coordinates");
    return result;
  };
  let ax = 0, ay = 0, bx = 0, by = 0, aMoveX = 0, aMoveY = 0, bMoveX = 0, bMoveY = 0;
  return start.map((a, i) => {
    const b = end[i]!;
    if (a.type === SVGPathData.CLOSE_PATH && b.type === SVGPathData.CLOSE_PATH) {
      ax = aMoveX; ay = aMoveY; bx = bMoveX; by = bMoveY;
      return "Z";
    }
    if ((a.type === SVGPathData.MOVE_TO && b.type === SVGPathData.MOVE_TO) ||
        (a.type === SVGPathData.LINE_TO && b.type === SVGPathData.LINE_TO)) {
      ax = a.x; ay = a.y; bx = b.x; by = b.y;
      if (a.type === SVGPathData.MOVE_TO) {
        aMoveX = ax; aMoveY = ay; bMoveX = bx; bMoveY = by;
      }
      return printPathCommand({ ...a, x: blend(ax, bx), y: blend(ay, by) });
    }
    if ((a.type === SVGPathData.CURVE_TO || (promoteLines && a.type === SVGPathData.LINE_TO)) &&
        (b.type === SVGPathData.CURVE_TO || (promoteLines && b.type === SVGPathData.LINE_TO))) {
      // A straight cubic with coincident endpoint handles can morph into an
      // authored Bézier without introducing a bend at the line endpoint.
      const result = printPathCommand({
        type: SVGPathData.CURVE_TO, relative: false,
        x1: blend(a.type === SVGPathData.CURVE_TO ? a.x1 : ax, b.type === SVGPathData.CURVE_TO ? b.x1 : bx),
        y1: blend(a.type === SVGPathData.CURVE_TO ? a.y1 : ay, b.type === SVGPathData.CURVE_TO ? b.y1 : by),
        x2: blend(a.type === SVGPathData.CURVE_TO ? a.x2 : a.x, b.type === SVGPathData.CURVE_TO ? b.x2 : b.x),
        y2: blend(a.type === SVGPathData.CURVE_TO ? a.y2 : a.y, b.type === SVGPathData.CURVE_TO ? b.y2 : b.y),
        x: blend(a.x, b.x), y: blend(a.y, b.y),
      });
      ax = a.x; ay = a.y; bx = b.x; by = b.y;
      return result;
    }
    throw new Error(mismatch);
  }).join(" ");
}

type PathExtrapolation = "extend" | "clamp" | "wrap";
type PathEasing = (progress: number) => number;
export type InterpolatePathsOptions = {
  easing?: PathEasing | readonly PathEasing[];
  extrapolateLeft?: PathExtrapolation;
  extrapolateRight?: PathExtrapolation;
  posterize?: number;
};
const pathExtrapolation: readonly PathExtrapolation[] = ["extend", "clamp", "wrap"];

/** Morph between successive SVG keyframes using the scoped composition clock. */
export function interpolatePaths(input: number, inputRange: readonly number[],
  outputRange: readonly string[], options: InterpolatePathsOptions = {}): string {
  if (!Number.isFinite(input) || !inputRange.length || inputRange.length !== outputRange.length) {
    throw new Error("Path keyframes require finite input and equally sized nonempty ranges");
  }
  const last = inputRange.length - 1;
  for (let i = 0; i <= last; i++) {
    if (!Number.isFinite(inputRange[i]) || (i > 0 && inputRange[i]! <= inputRange[i - 1]!)) {
      throw new Error("Path keyframe times must be finite and strictly increasing");
    }
  }
  const { easing, posterize, extrapolateLeft = "extend", extrapolateRight = "extend" } = options;
  if (!pathExtrapolation.includes(extrapolateLeft) || !pathExtrapolation.includes(extrapolateRight)) {
    throw new Error("Path keyframe extrapolation must be extend, clamp, or wrap");
  }
  if (easing !== undefined && typeof easing !== "function" &&
      (!Array.isArray(easing) || easing.length !== last ||
       Array.from(easing).some(curve => typeof curve !== "function"))) {
    throw new Error("Path keyframes need one easing function per segment");
  }
  if (posterize !== undefined) {
    if (!Number.isFinite(posterize) || posterize <= 0) throw new Error("posterize must be a positive finite number");
    input = Math.floor(input / posterize) * posterize;
    if (!Number.isFinite(input)) throw new Error("Posterized path keyframe input must be finite");
  }
  if (last === 0) return interpolatePath(0, outputRange[0]!, outputRange[0]!);
  const firstTime = inputRange[0]!, lastTime = inputRange[last]!;
  input = wrapInput(input, firstTime, lastTime, extrapolateLeft, extrapolateRight);
  if (extrapolateLeft === "clamp") input = Math.max(firstTime, input);
  if (extrapolateRight === "clamp") input = Math.min(lastTime, input);

  // An interior keyframe belongs to the preceding segment. This matters
  // when the authored easing does not end at exactly 1.
  let index = 0;
  while (index < last - 1 && input > inputRange[index + 1]!) index++;
  const from = inputRange[index]!, to = inputRange[index + 1]!;
  if (!Number.isFinite(to - from)) throw new Error("Path keyframe segment duration must be finite");
  const t = (input - from) / (to - from);
  const curve = typeof easing === "function" ? easing : easing?.[index];
  return blendPath(curve ? curve(t) : t, outputRange[index]!, outputRange[index + 1]!, true);
}

export function getSubpaths(path: string): string[] {
  const original = readPath(path);
  const absolute = new SVGPathData(original.map(command => ({ ...command }))).toAbs().commands;
  requireFiniteCommands(absolute);
  const result: string[] = [];
  let part: string[] = [];
  for (let i = 0; i < original.length; i++) {
    const command = original[i]!;
    if (command.type === SVGPathData.MOVE_TO) {
      if (part.length) result.push(part.join(" "));
      // Anchor each contour independently, without altering its following
      // relative drawing commands or adding any stroke between contours.
      part = [printPathCommand(absolute[i]!)];
    } else {
      part.push(printPathCommand(command));
    }
  }
  if (part.length) result.push(part.join(" "));
  return result;
}

export function reversePath(path: string): string {
  const { commands } = new SVGPathData(readPath(path).map(drawingCommand)).toAbs().normalizeST();
  requireFiniteCommands(commands);
  const result: PathCommand[] = [];
  let buffered: PathCommand[] = [];
  let x = 0, y = 0, startX = 0, startY = 0;
  let active = false;
  const flush = (closed: boolean) => {
    result.push({ type: SVGPathData.MOVE_TO, x, y, relative: false });
    for (let i = buffered.length - 1; i >= 0; i--) result.push(buffered[i]!);
    if (closed) result.push({ type: SVGPathData.CLOSE_PATH });
    buffered = [];
    active = false;
  };
  for (const command of commands) {
    if (command.type === SVGPathData.MOVE_TO) {
      if (active) flush(false);
      ({ x, y } = command);
      startX = x;
      startY = y;
      active = true;
      continue;
    }
    if (command.type === SVGPathData.CLOSE_PATH) {
      flush(true);
      x = startX;
      y = startY;
      continue;
    }
    // A drawing command immediately after a close starts at that contour's
    // initial point. Buffer it as a fresh contour, not a zero-length join.
    active = true;
    switch (command.type) {
      case SVGPathData.HORIZ_LINE_TO:
      case SVGPathData.VERT_LINE_TO:
      case SVGPathData.LINE_TO:
        buffered.push({ type: SVGPathData.LINE_TO, x, y, relative: false });
        break;
      case SVGPathData.QUAD_TO:
        buffered.push({ ...command, x, y });
        break;
      case SVGPathData.CURVE_TO:
        buffered.push({ ...command, x1: command.x2, y1: command.y2, x2: command.x1, y2: command.y1, x, y });
        break;
      case SVGPathData.ARC:
        // Same endpoints make an SVG arc a no-op. Keep the contour rather
        // than passing this degenerate arc through a cubic approximation.
        if (command.x !== x || command.y !== y) {
          buffered.push({ ...command, sweepFlag: command.sweepFlag ? 0 : 1, x, y });
        }
        break;
      default:
        throw new Error("Could not expand a smooth SVG path command");
    }
    if ("x" in command) x = command.x;
    if ("y" in command) y = command.y;
  }
  if (active) flush(false);
  requireFiniteCommands(result);
  return result.map(printPathCommand).join(" ");
}
