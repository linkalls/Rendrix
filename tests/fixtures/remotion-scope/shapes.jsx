import React from "react";
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import { Circle, Ellipse, Rect, Triangle } from "@remotion/shapes";

const at = (left, top) => ({ position: "absolute", left, top });
function Shapes({ effect = false, direction, cornerRadius }){
  return <AbsoluteFill>
    <Circle radius={12} fill="#f00" stroke="#00f" strokeWidth="4px" style={at(8, 8)}
      from={1} durationInFrames={1} effects={effect ? [{}] : undefined} />
    <Ellipse rx={18} ry={6} fill="#00f" style={at(8, 42)} />
    <Rect width={32} height={24} cornerRadius={6} fill="#0f0" style={at(48, 8)} />
    <Rect width={12} height={12} fill="#f00" style={at(60, 40)} hidden />
    <Triangle length={20} fill="#ff0" style={at(56, 40)} direction={direction} cornerRadius={cornerRadius} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="NativeShapes" component={Shapes}
  width={96} height={64} fps={10} durationInFrames={3} />);
