import React from "react";
import { AbsoluteFill, Composition, Solid, registerRoot, useCurrentFrame } from "remotion";

function Scene({ effects, invalidCrop, invalidRate }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill>
    <Solid width={20} height={16} color="#ff0000" style={{ position: "absolute", left: 2, top: 3 }} />
    <Solid width={12} height={10} color="#0000ff" from={1} durationInFrames={2}
      style={{ position: "absolute", left: 12, top: 8, opacity: 0.5 }}
      {...(effects ? { effects: [{}] } : {})} />
    <Solid width={3} height={3} color="#00ff00" hidden={frame !== 2}
      style={{ position: "absolute", left: 27, top: 2 }} />
    <Solid width={8} height={8} color="#ffff00"
      cropLeft={invalidCrop === "ratio" ? -1 : [0, 0.5, 0.75, 0.25][frame]}
      cropRight={0.25} cropTop={0.25} cropBottom={0.25}
      style={{ position: "absolute", left: 24, top: 7,
        ...(invalidCrop === "style" ? { clipPath: "polygon(0% 0%, 100% 0%, 100% 100%)" } : {}) }} />
    <Solid width={3} height={3} color="#ff00ff" from={1} durationInFrames={2}
      playbackRate={invalidRate ? 0 : 2}
      style={{ position: "absolute", left: 23, top: 20 }} />
    <Solid width={3} height={3} color="#00ffff" durationInFrames={1} playbackRate={0.5}
      style={{ position: "absolute", left: 28, top: 20 }} />
    <Solid width={5} height={5} style={{ position: "absolute", left: 25, top: 15 }} />
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Layers" component={Scene} width={32} height={24} fps={30} durationInFrames={4} />);
