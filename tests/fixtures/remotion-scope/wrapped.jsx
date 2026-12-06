import { AbsoluteFill, Composition, interpolate, registerRoot, useCurrentFrame } from "remotion";
import { interpolateStyles } from "@remotion/animation-utils";

const frames = [2, 5, 12];
const values = [4, 16, 30];
const options = { extrapolateRight: "wrap", easing: [x => x * x, x => x] };

function Scene() {
  const frame = useCurrentFrame();
  const left = interpolate(frame, frames, values, options);
  const css = interpolateStyles(frame, frames, values.map(x => ({left: `${x}px`})), options);
  return <AbsoluteFill style={{backgroundColor:"white"}}>
    <div style={{position:"absolute", left, top:2, width:4, height:4, backgroundColor:"red"}} />
    <div style={{position:"absolute", ...css, top:10, width:4, height:4, backgroundColor:"blue"}} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="Wrapped" component={Scene} width={40} height={16} fps={10} durationInFrames={20} />);
