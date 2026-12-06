import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";

function Scene() {
  const frame = useCurrentFrame();
  return <AbsoluteFill>
    <div style={{ position: "absolute", left: frame * 16, top: 0, width: 16, height: 16,
      background: frame === 0 ? "rgba(255,0,0,0.5)" : "rgba(0,0,255,0.5)" }} />
    <div style={{ position: "absolute", left: 32, top: 0, width: 16, height: 16, background: "#00ff00" }} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="Overlay" component={Scene} width={48} height={24} fps={30} durationInFrames={2} />);
