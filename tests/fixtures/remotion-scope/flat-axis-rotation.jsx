import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { interpolateStyles, makeTransform, rotateX, rotateY, rotateZ, translateX } from "@remotion/animation-utils";

function Card() {
  const frame = useCurrentFrame();
  const halfway = interpolateStyles(1, [0, 2], [{transform: rotateY(0)}, {transform: rotateY(120)}]).transform;
  const transform = [
    rotateY(0), halfway, rotateX(60), rotateY(180),
    makeTransform([translateX(8), rotateY(60), "translateZ(8px)"]),
    rotateY(90), rotateZ(90),
  ][frame];
  return <AbsoluteFill style={{backgroundColor:"#000000"}}>
    <div style={{ position:"absolute", left:32, top:24, width:96, height:48,
      transform, transformOrigin: frame === 2 ? "0 0" : frame === 4 ? "50% 50% 20px" : "50% 50%",
      backgroundColor:"#0000ff" }}>
      <div style={{ width:32, height:48, backgroundColor:"#ff0000" }} />
    </div>
    <div style={{ position:"absolute", left:0, top:0, width:8, height:8, backgroundColor:"#00ff00" }} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="FlatAxis" component={Card} width={160} height={96} fps={10} durationInFrames={7}/>);
