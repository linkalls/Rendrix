import type { CSSProperties, ReactNode } from "react";
import { Sequence } from "./index";

type Paint = {
  fill?: string;
  stroke?: string;
  strokeWidth?: number | string;
  strokeDasharray?: number | string;
  strokeDashoffset?: number | string;
  strokeLinecap?: "butt" | "round" | "square";
  strokeLinejoin?: "miter" | "round" | "bevel";
};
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

const svgLength = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?(?:px)?$/i;

function strokeLength(value: unknown, label: string, allowNegative = false) {
  const token = typeof value === "string" ? value.trim() : value;
  const n = typeof token === "number" ? token
    : typeof token === "string" && svgLength.test(token) ? Number(token.replace(/px$/i, "")) : NaN;
  if (!Number.isFinite(n) || (!allowNegative && n < 0)) {
    throw new Error("Native shape " + label + " requires " + (allowNegative ? "a finite" : "a nonnegative finite")
      + " SVG length (user units or px)");
  }
  return n;
}

function dashPattern(value: number | string | undefined) {
  if (value === undefined) return undefined;
  if (typeof value === "number") return String(strokeLength(value, "strokeDasharray"));
  if (typeof value !== "string" || value.length > 4096) {
    throw new Error("Native shape strokeDasharray requires a bounded list of SVG lengths");
  }
  if (value.trim() === "none") return "none";
  const parts = value.trim().split(/\s*,\s*|\s+/);
  if (parts.length > 128) throw new Error("Native shape strokeDasharray supports at most 128 lengths");
  return parts.map(part => strokeLength(part, "strokeDasharray")).join(" ");
}

function SvgShape({ width, height, draw, fill, stroke, strokeWidth, strokeDasharray, strokeDashoffset, strokeLinecap,
  strokeLinejoin, style, from, durationInFrames,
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
  if (strokeLinecap !== undefined && strokeLinecap !== "butt" && strokeLinecap !== "round" && strokeLinecap !== "square") {
    throw new Error("Native shape strokeLinecap must be butt, round, or square");
  }
  if (strokeLinejoin !== undefined && strokeLinejoin !== "miter" && strokeLinejoin !== "round" && strokeLinejoin !== "bevel") {
    throw new Error("Native shape strokeLinejoin must be miter, round, or bevel");
  }
  const paint = {
    fill: paintColor(fill), stroke: paintColor(stroke), strokeWidth: value,
    strokeDasharray: dashPattern(strokeDasharray),
    strokeDashoffset: strokeDashoffset === undefined ? undefined : strokeLength(strokeDashoffset, "strokeDashoffset", true),
    strokeLinecap, strokeLinejoin,
  };
  if (hidden) return null;
  return <Sequence from={from} durationInFrames={durationInFrames} layout="none">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} xmlns="http://www.w3.org/2000/svg"
      style={{ overflow: "visible", ...style }}>{draw(paint)}</svg>
  </Sequence>;
}

type RoundInstruction = { type: "M"; x: number; y: number } | { type: "Z" } | {
  type: "a"; rx: number; ry: number; xAxisRotation: 0; largeArcFlag: true; sweepFlag: boolean;
  dx: number; dy: number;
};

function roundPath(rx: number, ry: number, clockwise: boolean, endpoints: readonly (readonly [number, number])[]) {
  const instructions: RoundInstruction[] = [{ type: "M", x: rx, y: 0 }];
  for (const [dx, dy] of endpoints) {
    instructions.push({ type: "a", rx, ry, xAxisRotation: 0, largeArcFlag: true, sweepFlag: clockwise, dx, dy });
  }
  instructions.push({ type: "Z" });
  const path = instructions.map(step => {
    if (step.type === "Z") return "Z";
    if (step.type === "M") return `M ${step.x} ${step.y}`;
    return `a ${step.rx} ${step.ry} 0 1 ${step.sweepFlag ? 1 : 0} ${step.dx} ${step.dy}`;
  }).join(" ");
  return { path, width: 2 * rx, height: 2 * ry, transformOrigin: `${rx} ${ry}`, instructions };
}

export function makeCircle({ radius }: { radius: number }) {
  const r = dimension(radius, "Circle radius");
  return roundPath(r, r, true, [[0, 2 * r], [0, -2 * r]]);
}

export function makeEllipse({ rx, ry }: { rx: number; ry: number }) {
  // Match the public geometry helper's sweep and one-unit closing chord.
  // The Ellipse component below deliberately keeps its native SVG primitive.
  return roundPath(dimension(rx, "Ellipse rx"), dimension(ry, "Ellipse ry"), false, [[1, 0]]);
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
type RectArc = { type: "a"; rx: number; ry: number; xAxisRotation: 0;
  largeArcFlag: false; sweepFlag: true; dx: number; dy: number };
type Vertex = readonly [number, number];

function linearOutline(vertices: readonly [Vertex, ...Vertex[]]): Instruction[] {
  const [first, ...rest] = vertices;
  return [{ type: "M", x: first[0], y: first[1] },
    ...[...rest, first].map(([x, y]) => ({ type: "L" as const, x, y })), { type: "Z" }];
}

function angularPath(instructions: (Instruction | RectArc)[], width: number, height: number, pivot: Vertex) {
  return {
    path: instructions.map(step => {
      if (step.type === "Z") return "Z";
      if (step.type === "a") return `a ${step.rx} ${step.ry} 0 0 1 ${step.dx} ${step.dy}`;
      return `${step.type} ${step.x} ${step.y}`;
    }).join(" "),
    width, height, transformOrigin: pivot.join(" "), instructions,
  };
}

export function makeRect({ width, height, cornerRadius = 0, edgeRoundness }:
  Corners & { width: number; height: number }) {
  const w = dimension(width, "Rect width"), h = dimension(height, "Rect height");
  if (!Number.isFinite(cornerRadius) || cornerRadius < 0) {
    throw new Error("Rect cornerRadius must be a nonnegative finite number");
  }
  if (edgeRoundness != null) throw new Error("Native Rect supports cornerRadius, not edgeRoundness");
  const pivot = [w / 2, h / 2] as const;
  const radius = Math.min(cornerRadius, pivot[0], pivot[1]);
  if (radius === 0) return angularPath(linearOutline([[0, 0], [w, 0], [w, h], [0, h]]), w, h, pivot);

  // Each corner is a quarter circle. Start where the top edge meets the
  // right arc to keep the same stroke reveal order as the reference path.
  const right = w - radius, bottom = h - radius;
  const instructions: (Instruction | RectArc)[] = [{ type: "M", x: right, y: 0 }];
  for (const [x, y, dx, dy] of [
    [right, 0, radius, radius], [w, bottom, -radius, radius],
    [w - right, h, -radius, -radius], [0, h - bottom, radius, -radius],
  ] as const) {
    instructions.push({ type: "L", x, y }, { type: "a", rx: radius, ry: radius, xAxisRotation: 0,
      largeArcFlag: false, sweepFlag: true, dx, dy });
  }
  instructions.push({ type: "Z" });
  return angularPath(instructions, w, h, pivot);
}

export function makeTriangle({ length, direction = "right", cornerRadius = 0, edgeRoundness }:
  Corners & { length: number; direction?: TriangleDirection }) {
  const side = dimension(length, "Triangle length");
  if (cornerRadius !== 0 || edgeRoundness != null) {
    throw new Error("Native makeTriangle supports sharp corners only");
  }
  const half = side / 2;
  const altitude = Math.sqrt(side * side - half * half) || side * (Math.sqrt(3) / 2);
  const third = altitude / 3, twoThirds = 2 * altitude / 3;
  const triangle = (v: [Vertex, Vertex, Vertex], w: number, h: number, center: Vertex) =>
    angularPath(linearOutline(v), w, h, center);
  switch (direction) {
    case "up": return triangle([[half, 0], [0, altitude], [side, altitude]], side, altitude, [half, twoThirds]);
    case "down": return triangle([[0, 0], [side, 0], [half, altitude]], side, altitude, [half, third]);
    case "left": return triangle([[altitude, 0], [altitude, side], [0, half]], altitude, side, [twoThirds, half]);
    case "right": return triangle([[0, 0], [0, side], [altitude, half]], altitude, side, [third, half]);
    default: throw new Error("Triangle direction must be up, down, left, or right");
  }
}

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

type PieGeometry = {
  radius: number;
  progress: number;
  rotation?: number;
  counterClockwise?: boolean;
  closePath?: boolean;
};

type PieInstruction = Instruction | {
  type: "A"; rx: number; ry: number; xAxisRotation: number; largeArcFlag: boolean; sweepFlag: boolean;
  x: number; y: number;
};

export function makePie({ radius, progress, rotation = 0, counterClockwise = false, closePath = true }: PieGeometry) {
  const r = dimension(radius, "Pie radius");
  if (!Number.isFinite(progress) || !Number.isFinite(rotation)) {
    throw new Error("Pie progress and rotation must be finite numbers");
  }
  if (typeof counterClockwise !== "boolean" || typeof closePath !== "boolean") {
    throw new Error("Pie counterClockwise and closePath must be booleans");
  }
  // A spring can overshoot its target. Keep the sector bounded to one revolution.
  const fraction = Math.max(0, Math.min(progress, 1));
  const turn = Math.PI * 2;
  const angle = rotation % turn;
  const direction = counterClockwise ? -1 : 1;
  const point = (f: number) => {
    const a = angle + direction * f * turn;
    return { x: Number((r * (1 + Math.sin(a))).toFixed(5)), y: Number((r * (1 - Math.cos(a))).toFixed(5)) };
  };
  const start = point(0);
  const arc = (end: { x: number; y: number }): PieInstruction => ({
    type: "A", rx: r, ry: r, xAxisRotation: 0, largeArcFlag: false, sweepFlag: !counterClockwise, ...end,
  });
  const instructions: PieInstruction[] = [{ type: "M", ...start }];
  // SVG endpoints alone cannot describe a full circle, so split at the antipode.
  if (fraction > 0.5) instructions.push(arc(point(0.5)));
  instructions.push(arc(fraction === 0 || fraction === 1 ? start : point(fraction)));
  if (closePath) {
    // Closing the complete circle must not add a spoke; empty sectors have no radial line.
    if (fraction > 0 && fraction < 1) instructions.push({ type: "L", x: r, y: r });
    instructions.push({ type: "Z" });
  }
  const path = instructions.map(step => {
    if (step.type === "Z") return "Z";
    if (step.type === "A") return `A ${r} ${r} 0 0 ${step.sweepFlag ? 1 : 0} ${step.x} ${step.y}`;
    return `${step.type} ${step.x} ${step.y}`;
  }).join(" ");
  return { path, width: r * 2, height: r * 2, transformOrigin: `${r} ${r}`, instructions };
}

export function Pie({ radius, progress, rotation, counterClockwise, closePath, ...props }: ShapeProps & PieGeometry) {
  const { path, width, height } = makePie({ radius, progress, rotation, counterClockwise, closePath });
  return <SvgShape {...props} width={width} height={height} draw={paint => <path d={path} {...paint} />} />;
}
