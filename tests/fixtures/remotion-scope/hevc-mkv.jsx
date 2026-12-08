import React from "react";
import { AbsoluteFill, Audio, Composition, registerRoot, staticFile, useCurrentFrame } from "remotion";

function Scene() {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: frame < 4 ? "white" : "black" }}>
    <Audio src={staticFile("tones.wav")} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="HevcMkv" component={Scene} durationInFrames={8} fps={30}
  width={64} height={64} />);
