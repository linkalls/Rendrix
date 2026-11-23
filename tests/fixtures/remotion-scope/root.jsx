import React from "react";
import { AbsoluteFill, Composition, Folder, useCurrentFrame } from "remotion";
function Scene({ color }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{backgroundColor: frame === 1 ? "#0000ff" : color}} />;
}
export function Root() {
  return <Folder name="Examples"><Composition id="Intro" component={Scene}
    width={96} height={64} fps={25} durationInFrames={2} defaultProps={{color:"#00ff00"}} /></Folder>;
}
