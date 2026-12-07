import { AbsoluteFill, Composition, Freeze, OffthreadVideo, registerRoot, staticFile, useCurrentFrame } from "remotion";

function Clip() {
  const frame = useCurrentFrame();
  return <AbsoluteFill>
    <Freeze frame={0} active={frame >= 2 && frame < 4}>
      <OffthreadVideo src={staticFile("av.mp4")} />
    </Freeze>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="FreezeMedia" component={Clip} width={64} height={48} fps={10} durationInFrames={6} />);
