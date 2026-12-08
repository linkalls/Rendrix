import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { getBoundingBox, getLength, getPointAtLength, getTangentAtLength } from "@remotion/paths";

const path = "M50 70 H130 V130";
const box = getBoundingBox(path);
const length = getLength(path);
const pad = 20;
const width = box.width + 2 * pad;
const height = box.height + 2 * pad;

function Scene() {
  const distance = useCurrentFrame() * length / 4;
  const point = getPointAtLength(path, distance);
  const tangent = getTangentAtLength(path, distance);
  const angle = tangent ? Math.atan2(tangent.y, tangent.x) * 180 / Math.PI : 0;
  return <AbsoluteFill style={{ backgroundColor: "#fff" }}>
    <svg width={width} height={height} viewBox={`${box.x1 - pad} ${box.y1 - pad} ${width} ${height}`}>
      <path d={path} fill="none" stroke="#ccc" strokeWidth={2} />
      {point && <g transform={`translate(${point.x} ${point.y}) rotate(${angle})`}>
        <path d="M-9 -4H0V-8L12 0L0 8V4H-9Z" fill="#1030ec" />
      </g>}
    </svg>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="PathOrientation" component={Scene} durationInFrames={5} fps={10} width={width} height={height} />);
