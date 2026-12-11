import React from "react";
import { AbsoluteFill, Composition, Freeze, Sequence, registerRoot, useCurrentScale, usePixelDensity, useVideoConfig } from "remotion";

function Sample() {
  const density = usePixelDensity();
  const scale = useCurrentScale();
  const { width, height } = useVideoConfig();
  const colors = {0.5:"#0000ff", 1:"#00ff00", 1.5:"#ff0000", 2:"#ffffff"};
  const color = scale === 1 && width === 64 && height === 48 ? colors[density] : undefined;
  return <div style={{ position:"absolute", left:width / 2, top:8, width:16, height:16,
    backgroundColor:color ?? "#ff00ff" }} />;
}
function Density() {
  return <AbsoluteFill style={{backgroundColor:"#000000"}}>
    <Sequence from={1} durationInFrames={2} layout="none">
      <Freeze frame={0}><Sample /></Freeze>
    </Sequence>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="Density" component={Density} width={64} height={48} fps={10} durationInFrames={4} />);
