import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { makeTransform, skew, skewX, skewY, translate } from "@remotion/animation-utils";

function Scene() {
  const frame = useCurrentFrame();
  const rotation = [skew(0), skewX(45), skewY(-45)][frame];
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    <div style={{
      position: "absolute", left: 0, top: 0, width: 8, height: 8,
      backgroundColor: "#f00", transformOrigin: "0 0",
      transform: makeTransform([translate(12, 12), rotation]),
    }}/>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Axes" component={Scene} width={32} height={32} fps={30} durationInFrames={3} />);
