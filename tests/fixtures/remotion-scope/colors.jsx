import { AbsoluteFill, Composition, interpolateColors, registerRoot, useCurrentFrame } from "remotion";

function Palette() {
  const color = interpolateColors(useCurrentFrame(), [0, 2, 4], ["red", "#00ff00", "blue"]);
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}
registerRoot(() => <>
  <Composition id="Palette" component={Palette} width={16} height={16} fps={24} durationInFrames={5} />
  <Composition id="Pair" component={ColorPair} width={16} height={16} fps={24} durationInFrames={5} />
</>);

function ColorPair() {
  const color = interpolateColors(useCurrentFrame(), [0, 4], ["red", "blue"], {easing: t => t * t});
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}
