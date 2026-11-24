import { AbsoluteFill, Composition, Freeze, Sequence, registerRoot, useCurrentFrame } from "remotion";

function Colors({ palette, style }) {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ ...style, backgroundColor: palette[frame] ?? "#ff00ff" }} />;
}
function Video() {
  return (
    <AbsoluteFill style={{ backgroundColor: "#000000" }}>
      <Sequence from={1} durationInFrames={4} layout="none">
        <Freeze frame={3} active={(f) => f < 2}>
          <Sequence from={2} durationInFrames={2} layout="none">
            <Colors palette={["#ff0000", "#00ff00"]} />
          </Sequence>
        </Freeze>
        <Freeze frame={4} active={false}>
          <Colors palette={["#ff0000", "#ffff00", "#00ff00", "#0000ff"]} style={{ width: 8, height: 8 }} />
        </Freeze>
        <Freeze frame={1}>
          <Colors palette={["#ff00ff", "#00ffff"]} style={{ left: 56, width: 8, height: 8 }} />
        </Freeze>
      </Sequence>
    </AbsoluteFill>
  );
}
registerRoot(() => <Composition id="HoldClock" component={Video} width={64} height={48} fps={12} durationInFrames={6} />);
