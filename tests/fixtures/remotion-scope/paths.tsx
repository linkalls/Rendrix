import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { evolvePath, getLength, getPointAtLength } from "@remotion/paths";

const path = "M20 22 H80 V62";
const length = getLength(path);

function Scene() {
  const progress = useCurrentFrame() / 4;
  const dot = getPointAtLength(path, progress * length);
  return <AbsoluteFill style={{ backgroundColor: "#fff" }}>
    <svg width={128} height={96} viewBox="0 0 128 96">
      <path d={path} fill="none" stroke="#e02010" strokeWidth={6} strokeLinecap="round" {...evolvePath(progress, path)} />
      {dot && <circle cx={dot.x} cy={dot.y} r={5} fill="#1030ec" />}
    </svg>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="PathMotion" component={Scene} durationInFrames={5} fps={10} width={128} height={96} />);
