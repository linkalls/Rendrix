import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { makePie, Pie } from "@remotion/shapes";

const pos = (left, top) => ({ position: "absolute", left, top });
function Shape({ invalid, effects }) {
  const f = useCurrentFrame();
  const { path, width, height } = makePie({ radius: 10, progress: 0.25, closePath: false, rotation: Math.PI / 2 });
  return <AbsoluteFill>
    <Pie radius={14} progress={invalid ?? f / 2} fill="#e22" style={pos(4, 4)} effects={effects} />
    <Pie radius={14} progress={0.25} counterClockwise fill="#3f3" style={pos(39, 4)} from={1} durationInFrames={1} />
    <svg width={width} height={height} style={pos(20, 40)}>
      <path d={path} fill="none" stroke="#08f" strokeWidth={4} />
    </svg>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="PieShapes" component={Shape} width={80} height={64} fps={10} durationInFrames={3} />);
