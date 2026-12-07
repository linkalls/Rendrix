import { AbsoluteFill, Composition, Sequence, registerRoot, useCurrentFrame, useVideoConfig } from "remotion";

function Markers() {
  const { width, height } = useVideoConfig();
  return <AbsoluteFill style={{ backgroundColor: "#ff0000" }}>
    <div style={{ position: "absolute", left: width / 2 - 2, top: height / 2 - 2, width: 4, height: 4, backgroundColor: "#ffffff" }} />
  </AbsoluteFill>;
}

function Scene() {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: "#000000" }}>
    <Sequence width={40} height={24} style={{ left: 8, top: 8 }}
      cropLeft={[0, .25, .75, 0][frame]} cropRight={[0, .125, .5, 0][frame]}
      cropTop={[0, .25, 0, 0][frame]} cropBottom={[0, .25, 0, .5][frame]}>
      <Markers />
    </Sequence>
    <div style={{ position: "absolute", left: 54, top: 10, width: 8, height: 8, backgroundColor: "#00ff00" }} />
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Crop" component={Scene} width={64} height={48} fps={10} durationInFrames={4} />);
