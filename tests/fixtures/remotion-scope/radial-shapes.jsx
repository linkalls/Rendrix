import React from "react";
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import { makePolygon, makeStar, Polygon, Star } from "@remotion/shapes";

const at = (left, top) => ({ position: "absolute", left, top });
function Shapes({ cornerRadius, effects, edgeRoundness, points = 5 }) {
  const polygon = makePolygon({ points: 4, radius: 7 });
  const star = makeStar({ points: 5, innerRadius: 4, outerRadius: 7 });
  return <AbsoluteFill>
    <Polygon points={points} radius={13} fill="#f00" stroke="#0077ff" strokeWidth={2} style={at(8, 9)}
      from={1} durationInFrames={1} cornerRadius={cornerRadius} />
    <Star points={6} innerRadius={8} outerRadius={15} fill="#0f0" style={at(54, 9)}
      effects={effects} edgeRoundness={edgeRoundness} />
    <Star points={5} innerRadius={8} outerRadius={15} fill="#fff" style={at(86, 9)} hidden />
    <svg width={polygon.width} height={polygon.height} style={at(22, 43)}>
      <path d={polygon.path} fill="#ff0" />
    </svg>
    <svg width={star.width} height={star.height} style={at(56, 43)}>
      <path d={star.path} fill="#f0f" />
    </svg>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="RadialShapes" component={Shapes}
  width={112} height={72} fps={10} durationInFrames={3} />);
