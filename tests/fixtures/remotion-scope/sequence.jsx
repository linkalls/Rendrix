import { AbsoluteFill, Composition, Sequence, registerRoot, useCurrentFrame } from "remotion";

function Preceding() {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: frame === 3 ? "#ffffff" : "#ff00ff" }} />;
}

function Nested() {
  const frame = useCurrentFrame();
  const color = frame === 4 ? "#00ff00" : frame === 5 ? "#ff0000" : "#ff00ff";
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}

function Video() {
  return (
    <AbsoluteFill style={{ backgroundColor: "#000000" }}>
      <Sequence from={-2} durationInFrames={3} trimBefore={1}>
        <Preceding />
      </Sequence>
      <Sequence from={1} durationInFrames={3} trimBefore={2} layout="none">
        <AbsoluteFill style={{ backgroundColor: "#0000ff" }}>
          <Sequence from={3} durationInFrames={3} trimBefore={4} layout="none">
            <Nested />
          </Sequence>
        </AbsoluteFill>
      </Sequence>
    </AbsoluteFill>
  );
}

registerRoot(() => <Composition id="TrimClock" component={Video} width={64} height={48} fps={12} durationInFrames={6} />);
