import { AbsoluteFill, Composition, interpolate, registerRoot, useCurrentFrame } from "remotion";

function Scene() {
  const frame = useCurrentFrame();
  const scale = interpolate(frame, [0, 64], [0, 1], {output: "perceptual-scale"});
  return <AbsoluteFill style={{backgroundColor:"white"}}>
    <div style={{position:"absolute", left:8, top:8, width:16, height:16, backgroundColor:"red", transform:`scale(${scale})`}} />
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="PerceptualScale" component={Scene} width={32} height={32} fps={30} durationInFrames={65} />);
