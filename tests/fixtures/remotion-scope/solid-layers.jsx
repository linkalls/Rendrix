import React from "react";
import { AbsoluteFill, Composition, Solid, registerRoot, useCurrentFrame } from "remotion";

function Scene({ effects }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill>
    <Solid width={20} height={16} color="#ff0000" style={{ position: "absolute", left: 2, top: 3 }} />
    <Solid width={12} height={10} color="#0000ff" from={1} durationInFrames={2}
      style={{ position: "absolute", left: 12, top: 8, opacity: 0.5 }}
      {...(effects ? { effects: [{}] } : {})} />
    <Solid width={3} height={3} color="#00ff00" hidden={frame !== 2}
      style={{ position: "absolute", left: 27, top: 2 }} />
    <Solid width={5} height={5} style={{ position: "absolute", left: 25, top: 15 }} />
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Layers" component={Scene} width={32} height={24} fps={30} durationInFrames={4} />);
