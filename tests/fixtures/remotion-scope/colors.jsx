import { AbsoluteFill, Composition, Easing, interpolateColors, registerRoot, useCurrentFrame } from "remotion";

function Palette() {
  const color = interpolateColors(useCurrentFrame(), [0, 2, 4], ["red", "#00ff00", "blue"]);
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}
registerRoot(() => <>
  <Composition id="Palette" component={Palette} width={16} height={16} fps={24} durationInFrames={5} />
  <Composition id="OkPalette" component={OkPalette} width={16} height={16} fps={24} durationInFrames={5} />
  <Composition id="SpringPalette" component={SpringPalette} width={16} height={16} fps={24} durationInFrames={7} />
  <Composition id="Pair" component={ColorPair} width={16} height={16} fps={24} durationInFrames={5} />
</>);

function ColorPair() {
  const color = interpolateColors(useCurrentFrame(), [0, 4], ["red", "blue"], {easing: t => t * t});
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}

function SpringPalette() {
  const color = interpolateColors(useCurrentFrame(), [0, 2, 4], ["#236498", "#977296", "#31dd31"], {
    easing: [Easing.spring({ damping: 9, stiffness: 92, mass: 1, durationRestThreshold: 0.08, allowTail: true }), Easing.linear],
  });
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}

function OkPalette() {
  const color = interpolateColors(useCurrentFrame(), [0, 2, 4], [
    "oklch(.7 .4 130)", "oklab(.7 .06 .07)", "oklch(62.3% .214 259.815)",
  ]);
  return <AbsoluteFill style={{ backgroundColor: color }} />;
}
