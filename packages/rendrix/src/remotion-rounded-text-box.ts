type Point = { x: number; y: number };
type DrawInstruction =
  | ({ type: "M" | "L" } & Point)
  | ({ type: "C"; cp1x: number; cp1y: number; cp2x: number; cp2y: number } & Point)
  | { type: "Z" };
type Band = { left: number; right: number; top: number; bottom: number };
type RoundedVertex = { enter: Point; leave: Point; control1?: Point; control2?: Point };

const quarterCircleControl = 4 / 3 * Math.tan(Math.PI / 8);
const maxDimension = 32768;
const maxBands = 256;

function dimension(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maxDimension) {
    throw new Error(`createRoundedTextBox: ${label} must be a finite number from 0 to ${maxDimension}`);
  }
  return value;
}

// Walk the right boundary down and the left boundary up. Each width change
// contributes both sides of a horizontal step, including a zero-length step
// where two lines have the same width.
function silhouette(bands: Band[]): Point[] {
  const first = bands[0]!;
  const walk = [{ x: first.left, y: first.top }, { x: first.right, y: first.top }];
  for (const [i, band] of bands.entries()) {
    walk.push({ x: band.right, y: band.bottom });
    const next = bands[i + 1];
    if (next) walk.push({ x: next.right, y: band.bottom });
  }
  const last = bands.at(-1)!;
  walk.push({ x: last.left, y: last.bottom });
  for (let i = bands.length - 1; i > 0; i--) {
    const band = bands[i]!;
    walk.push({ x: band.left, y: band.top }, { x: bands[i - 1]!.left, y: band.top });
  }
  return walk;
}

function roundVertex(prior: Point, current: Point, next: Point, maximum: number): RoundedVertex {
  const ax = prior.x - current.x, ay = prior.y - current.y;
  const bx = next.x - current.x, by = next.y - current.y;
  // Every segment is horizontal or vertical; a vanishing step or a
  // straight segment has no corner. Reserve half of each edge for its
  // neighboring corner, even on a very narrow line.
  if (maximum === 0 || ax * by - ay * bx === 0) {
    return { enter: current, leave: current };
  }
  const radius = Math.min(maximum, (Math.abs(ax) + Math.abs(ay)) / 2,
    (Math.abs(bx) + Math.abs(by)) / 2);
  const ux = Math.sign(ax), uy = Math.sign(ay), vx = Math.sign(bx), vy = Math.sign(by);
  const enter = { x: current.x + ux * radius, y: current.y + uy * radius };
  const leave = { x: current.x + vx * radius, y: current.y + vy * radius };
  const handle = radius * quarterCircleControl;
  return {
    enter,
    leave,
    control1: { x: enter.x - ux * handle, y: enter.y - uy * handle },
    control2: { x: leave.x - vx * handle, y: leave.y - vy * handle },
  };
}

function encodePath(instructions: readonly DrawInstruction[]): string {
  return instructions.map(i => {
    if (i.type === "Z") return "Z";
    if (i.type === "C") return `C ${i.cp1x} ${i.cp1y} ${i.cp2x} ${i.cp2y} ${i.x} ${i.y}`;
    return `${i.type} ${i.x} ${i.y}`;
  }).join(" ");
}

export function createRoundedTextBox(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("createRoundedTextBox expects an options object");
  }
  const { textMeasurements, textAlign, horizontalPadding, borderRadius } = input as Record<string, unknown>;
  if (textAlign !== "left" && textAlign !== "center" && textAlign !== "right") {
    throw new Error("createRoundedTextBox: textAlign must be left, center or right");
  }
  if (!Array.isArray(textMeasurements) || textMeasurements.length > maxBands) {
    throw new Error(`createRoundedTextBox: textMeasurements must be an array of up to ${maxBands} lines`);
  }
  const padding = dimension(horizontalPadding, "horizontalPadding");
  const radius = dimension(borderRadius, "borderRadius");
  const lines: { width: number; height: number }[] = [];
  let width = 0, height = 0;
  for (const [index, size] of textMeasurements.entries()) {
    if (!size || typeof size !== "object" || Array.isArray(size)) {
      throw new TypeError(`createRoundedTextBox: textMeasurements[${index}] must be a measurement`);
    }
    const lineWidth = dimension(size.width, `textMeasurements[${index}].width`) + 2 * padding;
    const lineHeight = dimension(size.height, `textMeasurements[${index}].height`);
    if (lineHeight === 0) continue;
    lines.push({ width: lineWidth, height: lineHeight });
    width = Math.max(width, lineWidth);
    height += lineHeight;
  }
  const boundingBox = { x1: 0, y1: 0, x2: width, y2: height, width, height, viewBox: `0 0 ${width} ${height}` };
  const instructions: DrawInstruction[] = [];
  if (width === 0 || height === 0) return { d: "", boundingBox, instructions };
  const divisor = textAlign === "center" ? 2 : 1;
  let top = 0;
  const bands = lines.map(line => {
    const left = textAlign === "left" ? 0 : (width - line.width) / divisor;
    const right = textAlign === "right" ? width : left + line.width;
    const band = { left, right, top, bottom: top + line.height };
    top = band.bottom;
    return band;
  });
  const outline = silhouette(bands);
  const corners = outline.map((point, index) => roundVertex(
    outline[(index + outline.length - 1) % outline.length]!,
    point,
    outline[(index + 1) % outline.length]!,
    radius,
  ));
  instructions.push({ type: "M", ...corners[0]!.leave });
  for (let i = 1; i <= corners.length; i++) {
    const corner = corners[i % corners.length]!;
    instructions.push({ type: "L", ...corner.enter });
    if (corner.control1 && corner.control2) {
      instructions.push({
        type: "C",
        cp1x: corner.control1.x,
        cp1y: corner.control1.y,
        cp2x: corner.control2.x,
        cp2y: corner.control2.y,
        ...corner.leave,
      });
    }
  }
  instructions.push({ type: "Z" });
  return { d: encodePath(instructions), boundingBox, instructions };
}
