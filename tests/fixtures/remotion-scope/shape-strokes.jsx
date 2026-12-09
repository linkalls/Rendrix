import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { Circle, Ellipse, Rect, Triangle, Polygon, Star, Pie, makePie } from "@remotion/shapes";
import { evolvePath } from "@remotion/paths";

const at = (left, top) => ({ position: "absolute", left, top });
const g = { radius: 21, progress: 0.75, closePath: false };
function Drawing({ mode = "shape", dasharray, dashoffset, cap, join }) {
  const frame = useCurrentFrame();
  const arc = makePie(g);
  const dashes = evolvePath(frame / 4, arc.path);
  const paint = { fill: "none", stroke: "#f40", strokeWidth: "5px",
    strokeDasharray: dasharray === undefined ? dashes.strokeDasharray : dasharray,
    strokeDashoffset: dashoffset === undefined ? dashes.strokeDashoffset : dashoffset,
    strokeLinecap: cap ?? "round", strokeLinejoin: join ?? "bevel" };
  const common = { fill: "none", stroke: "#0aa", strokeWidth: 3,
    strokeDasharray: "6px, 4 2", strokeDashoffset: "-2px", strokeLinecap: "square", strokeLinejoin: "round" };
  return <AbsoluteFill>
    {mode === "raw" ? <svg width={arc.width} height={arc.height} style={{ ...at(8, 6), overflow: "visible" }}
        viewBox={`0 0 ${arc.width} ${arc.height}`}>
      <path d={arc.path} {...paint} strokeWidth={5} />
    </svg> : <Pie {...g} {...paint} style={at(8, 6)} />}
    <Circle radius={10} {...common} style={at(61, 6)} />
    <Ellipse rx={10} ry={7} {...common} style={at(92, 7)} />
    <Rect width={20} height={16} cornerRadius={3} {...common} style={at(60, 35)} />
    <Triangle length={20} {...common} style={at(92, 34)} />
    <Polygon points={5} radius={9} {...common} style={at(8, 59)} />
    <Star points={5} outerRadius={10} innerRadius={5} {...common} style={at(36, 59)} />
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="StrokeDemo" component={Drawing}
  width={120} height={84} fps={12} durationInFrames={5} />);
