import React from "react";
import { AbsoluteFill, Composition, registerRoot } from "remotion";

function Bars() {
  const colors = ["#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000"];
  return <AbsoluteFill style={{ display: "flex", flexDirection: "row" }}>
    {colors.map(color => <div key={color} style={{ backgroundColor: color, width: 32, height: 64 }} />)}
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="ColorBars" component={Bars} durationInFrames={3} fps={10} width={160} height={64} />);
