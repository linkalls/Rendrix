import { AbsoluteFill, Composition, Sequence, registerRoot, useCurrentFrame } from "remotion";

function Mark({ side, palette }) {
  const frame = useCurrentFrame();
  return <div style={{ position: "absolute", top: 4, left: side, width: 8, height: 8,
    background: palette[frame] ?? "#ff00ff" }} />;
}

function Scene() {
  const parentFrame = useCurrentFrame();
  return <AbsoluteFill style={{ background: "#000" }}>
    <Sequence from={1} durationInFrames={3} trimBefore={2} layout="none" freeze={parentFrame === 3 ? null : 5}>
      <Sequence from={1} layout="none">
        <Mark side={4} palette={["#fff", "#fff", "#fff", "#0000ff", "#ff0000"]} />
      </Sequence>
    </Sequence>
    <Mark side={20} palette={["#fff", "#0000ff", "#00ff00", "#ff0000", "#fff"]} />
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="SequenceFreeze" component={Scene} width={32} height={16} fps={12} durationInFrames={5} />);
