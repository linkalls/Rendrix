import { AbsoluteFill, Composition, Sequence, registerRoot, useCurrentFrame } from "remotion";

function Marker() {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ background: { 2: "#f00", 3: "#0f0", 4: "#00f" }[frame] ?? "#f0f" }} />;
}

function Scene() {
  return <AbsoluteFill style={{ background: "#000" }}>
    <Sequence from={1} durationInFrames={7} layout="none">
      <Sequence from={1} durationInFrames={3} trimBefore={2} loop layout="none"><Marker /></Sequence>
    </Sequence>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="SequenceLoop" component={Scene} width={32} height={16} fps={12} durationInFrames={9} />);
