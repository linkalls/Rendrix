import { svgPathProperties } from "svg-path-properties";
import { SVGPathData } from "svg-pathdata";

type PathMetrics = { geometry: InstanceType<typeof svgPathProperties>; length: number };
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
  const entry = { geometry, length };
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

export function getPointAtLength(path: string, distance: number): { x: number; y: number } | null {
  if (!Number.isFinite(distance) || distance < 0) throw new Error("Path distance must be finite and nonnegative");
  const { geometry, length } = pathMetrics(path);
  if (distance > length) return null;
  const point = geometry.getPointAtLength(distance);
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Could not measure a finite SVG path point");
  return point;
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
