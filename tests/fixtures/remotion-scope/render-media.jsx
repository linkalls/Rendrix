import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";

function Scene({ colors }) {
  return <AbsoluteFill style={{backgroundColor: colors[useCurrentFrame()]}} />;
}

registerRoot(() => <Composition id="Native" component={Scene} durationInFrames={5} fps={10}
  width={64} height={48} defaultProps={{ colors: ["#000", "#000", "#000", "#000", "#000"] }} />);
