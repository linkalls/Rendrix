import React from "react";
import { AbsoluteFill, Audio, Composition, registerRoot, staticFile, useCurrentFrame } from "remotion";

function Scene() {
  const frame = useCurrentFrame();
  const backgroundColor = frame < 6 ? "#fff" : frame < 12 ? "#888" : "#000";
  return <AbsoluteFill style={{backgroundColor}}><Audio src={staticFile("tones.wav")} /></AbsoluteFill>;
}

registerRoot(() => <Composition id="Cuts" component={Scene} durationInFrames={18} fps={10}
  width={64} height={48} />);
