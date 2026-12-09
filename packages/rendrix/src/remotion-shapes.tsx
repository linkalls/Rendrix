import type { CSSProperties, ReactNode } from "react";
import { Sequence } from "./index";

type Paint = { fill?: string; stroke?: string; strokeWidth?: number | string };
type ShapeProps = Paint & {
  style?: CSSProperties;
  from?: number;
  durationInFrames?: number;
  hidden?: boolean;
  name?: string;
  showInTimeline?: boolean;
  effects?: readonly unknown[];
  pixelDensity?: number;
  debug?: boolean;
};

function dimension(value: number, label: string) {
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) {
    throw new Error(`${label} must be a positive finite number at most 1000000`);
  }
  return value;
}

function paintColor(value: string | undefined) {
  if (value === undefined || value === "none") return value;
  if (typeof value !== "string" || !Bun.color(value, "{rgba}")) {
    throw new Error("Native shapes require a plain CSS color or none for fill and stroke");
  }
  return value;
}

function SvgShape({ width, height, draw, fill, stroke, strokeWidth, style, from, durationInFrames,
  hidden, name: _name, showInTimeline: _showInTimeline, effects, pixelDensity = 1, debug, ...rest }:
  ShapeProps & { width: number; height: number; draw: (paint: Paint) => ReactNode }) {
  if (Object.keys(rest).length) throw new Error("Unsupported native shape props: " + Object.keys(rest).join(", "));
  if ((effects !== undefined && (!Array.isArray(effects) || effects.length > 0)) || pixelDensity !== 1 || debug) {
    throw new Error("Native shapes do not support canvas effects, non-default pixelDensity, or debug");
  }
  // SVG user units and CSS pixel lengths are equivalent in the authored viewBox.
  const value = typeof strokeWidth === "string" && /^(?:\d+(?:\.\d*)?|\.\d+)(?:px)?$/.test(strokeWidth.trim())
    ? Number(strokeWidth.trim().replace(/px$/, "")) : strokeWidth;
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new Error("Native shape strokeWidth requires a nonnegative number or pixel length");
  }
  const paint = { fill: paintColor(fill), stroke: paintColor(stroke), strokeWidth: value };
  if (hidden) return null;
  return <Sequence from={from} durationInFrames={durationInFrames} layout="none">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} xmlns="http://www.w3.org/2000/svg"
      style={{ overflow: "visible", ...style }}>{draw(paint)}</svg>
  </Sequence>;
}

export function Circle({ radius, ...props }: ShapeProps & { radius: number }) {
  const r = dimension(radius, "Circle radius");
  return <SvgShape {...props} width={2 * r} height={2 * r}
    draw={paint => <circle cx={r} cy={r} r={r} {...paint} />} />;
}

export function Ellipse({ rx, ry, ...props }: ShapeProps & { rx: number; ry: number }) {
  const x = dimension(rx, "Ellipse rx"), y = dimension(ry, "Ellipse ry");
  return <SvgShape {...props} width={2 * x} height={2 * y}
    draw={paint => <ellipse cx={x} cy={y} rx={x} ry={y} {...paint} />} />;
}

export function Rect({ width, height, cornerRadius = 0, edgeRoundness, ...props }:
  ShapeProps & { width: number; height: number; cornerRadius?: number; edgeRoundness?: number | null }) {
  const w = dimension(width, "Rect width"), h = dimension(height, "Rect height");
  if (!Number.isFinite(cornerRadius) || cornerRadius < 0) {
    throw new Error("Rect cornerRadius must be a nonnegative finite number");
  }
  if (edgeRoundness != null) throw new Error("Native Rect supports cornerRadius, not edgeRoundness");
  const rx = Math.min(cornerRadius, w / 2, h / 2);
  return <SvgShape {...props} width={w} height={h}
    draw={paint => <rect width={w} height={h} rx={rx} {...paint} />} />;
}

type TriangleDirection = "up" | "down" | "left" | "right";

export function Triangle({ length, direction = "up", cornerRadius = 0, edgeRoundness, ...props }:
  ShapeProps & { length: number; direction?: TriangleDirection; cornerRadius?: number; edgeRoundness?: number | null }) {
  const side = dimension(length, "Triangle length");
  const altitude = side * Math.sqrt(3) / 2;
  if (cornerRadius !== 0 || edgeRoundness != null) {
    throw new Error("Native Triangle supports sharp corners only");
  }
  const vertices = {
    up: [[side / 2, 0], [side, altitude], [0, altitude]],
    down: [[side / 2, altitude], [0, 0], [side, 0]],
    left: [[0, side / 2], [altitude, 0], [altitude, side]],
    right: [[altitude, side / 2], [0, side], [0, 0]],
  };
  if (!Object.hasOwn(vertices, direction)) {
    throw new Error("Triangle direction must be up, down, left, or right");
  }
  const points = vertices[direction].map(vertex => vertex.join(",")).join(" ");
  const horizontal = direction === "left" || direction === "right";
  return <SvgShape {...props} width={horizontal ? altitude : side} height={horizontal ? side : altitude}
    draw={paint => <polygon points={points} {...paint} />} />;
}

type Corners = { cornerRadius?: number; edgeRoundness?: number | null };
type PolygonGeometry = Corners & { points: number; radius: number };
type StarGeometry = Corners & { points: number; innerRadius: number; outerRadius: number };
type Instruction = { type: "M" | "L"; x: number; y: number } | { type: "Z" };

function radialPath(name: "Polygon" | "Star", points: number, radius: number, inner: number | undefined,
  { cornerRadius = 0, edgeRoundness }: Corners) {
  if (!Number.isInteger(points) || points < 3 || points > 256) {
    throw new Error(name + " points must be an integer from 3 to 256");
  }
  if (cornerRadius !== 0 || edgeRoundness != null) {
    throw new Error("Native " + name + " supports sharp corners only");
  }

  // Build clockwise in screen coordinates from the twelve o'clock vertex,
  // then move the actual bounds (not the circumscribed circle) to the origin.
  const count = inner === undefined ? points : points * 2;
  const vertices = Array.from({ length: count }, (_, i) => {
    const angle = i / count * 2 * Math.PI;
    const r = i % 2 === 0 ? radius : (inner ?? radius);
    return { x: r * Math.sin(angle), y: -r * Math.cos(angle) };
  });
  const minX = Math.min(...vertices.map(v => v.x));
  const minY = Math.min(...vertices.map(v => v.y));
  const width = Math.max(...vertices.map(v => v.x)) - minX;
  const height = Math.max(...vertices.map(v => v.y)) - minY;
  const instructions: Instruction[] = vertices.map(({ x, y }, i) => ({
    type: i === 0 ? "M" : "L", x: x - minX, y: y - minY,
  }));
  instructions.push({ type: "L", x: vertices[0]!.x - minX, y: vertices[0]!.y - minY });
  if (inner !== undefined) instructions.push({ type: "Z" });
  const path = instructions.map(i => i.type === "Z" ? "Z" : i.type + " " + i.x + " " + i.y).join(" ");
  return { path, width, height, transformOrigin: String(-minX) + " " + String(-minY), instructions };
}

export function makePolygon({ radius, points, cornerRadius, edgeRoundness }: PolygonGeometry) {
  return radialPath("Polygon", points, dimension(radius, "Polygon radius"), undefined, { cornerRadius, edgeRoundness });
}

export function makeStar({ innerRadius, outerRadius, points, cornerRadius, edgeRoundness }: StarGeometry) {
  return radialPath("Star", points, dimension(outerRadius, "Star outerRadius"),
    dimension(innerRadius, "Star innerRadius"), { cornerRadius, edgeRoundness });
}

export function Polygon({ radius, points, cornerRadius, edgeRoundness, ...props }: ShapeProps & PolygonGeometry) {
  const { path, width, height } = makePolygon({ radius, points, cornerRadius, edgeRoundness });
  return <SvgShape {...props} width={width} height={height} draw={paint => <path d={path} {...paint} />} />;
}

export function Star({ innerRadius, outerRadius, points, cornerRadius, edgeRoundness, ...props }: ShapeProps & StarGeometry) {
  const { path, width, height } = makeStar({ innerRadius, outerRadius, points, cornerRadius, edgeRoundness });
  return <SvgShape {...props} width={width} height={height} draw={paint => <path d={path} {...paint} />} />;
}
