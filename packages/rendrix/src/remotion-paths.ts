import { svgPathProperties } from "svg-path-properties";
import { SVGPathData } from "svg-pathdata";

type PathVector = { x: number; y: number };
type PathBox = { x1: number; y1: number; x2: number; y2: number; width: number; height: number; viewBox: string };
type PathMetrics = { geometry: InstanceType<typeof svgPathProperties>; length: number; canonical: string; bounds?: PathBox };
const paths = new Map<string, PathMetrics>();
const cacheSize = 32;
const maxCachedPathLength = 4096;

function pathMetrics(path: string): PathMetrics {
  if (typeof path !== "string" || !path.trim()) throw new Error("No SVG path provided");
  const found = paths.get(path);
  if (found) return found;

  // Parse the full SVG syntax (including adjacent arc flags) before passing
  // canonical commands to the independent geometry engine.
  const commands = SVGPathData.parse(path);
  if (commands[0]?.type !== SVGPathData.MOVE_TO) throw new Error("SVG path must start with a move command");
  const canonical = SVGPathData.encode(commands.map(command => {
    if (Object.values(command).some(value => typeof value === "number" && !Number.isFinite(value))) {
      throw new Error("SVG path coordinates must be finite");
    }
    if (command.type !== SVGPathData.ARC) return command;
    // SVG treats a zero-radius elliptical arc as a line to the endpoint.
    const { rX, rY, x, y, relative } = command;
    return rX === 0 || rY === 0 ? { type: SVGPathData.LINE_TO, x, y, relative }
      : { ...command, rX: Math.abs(rX), rY: Math.abs(rY) };
  }));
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
