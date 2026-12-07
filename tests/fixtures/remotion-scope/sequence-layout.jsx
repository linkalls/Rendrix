import { AbsoluteFill, Composition, Sequence, registerRoot, useCurrentFrame, useVideoConfig } from "remotion";
import "./sequence-layout.css";

function Marker() {
  const { width, height } = useVideoConfig();
  const frame = useCurrentFrame();
  const background = width === 18 && height === 12 && frame === 1 ? "#00ff00" : "#ff00ff";
  return <div style={{ position: "absolute", top: 2, left: 2, width: 4, height: 4, background }} />;
}

function Scene() {
  return <AbsoluteFill style={{ background: "#000" }}>
    <Sequence from={1} durationInFrames={2} width={18} height={20} className="clip-bg" style={{ left: 10, top: 8, width: 24 }}>
      <Sequence layout="none" height={12}><Marker /></Sequence>
    </Sequence>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="SequenceLayout" component={Scene} width={64} height={48} fps={12} durationInFrames={4} />);
