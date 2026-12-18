import React from "react";
import {AbsoluteFill, Composition, Html5Audio, registerRoot, staticFile} from "remotion";
import {TransitionSeries, linearTiming} from "@remotion/transitions";
import {wipe} from "@remotion/transitions/wipe";

const Scene = ({direction, transparentIncoming, withTone = false}) => <AbsoluteFill style={{background: "black"}}>
  <TransitionSeries>
    <TransitionSeries.Sequence durationInFrames={6}>
      <AbsoluteFill style={{background: "red"}}/>
    </TransitionSeries.Sequence>
    <TransitionSeries.Transition timing={linearTiming({durationInFrames: 4})} presentation={wipe({direction})}/>
    <TransitionSeries.Sequence durationInFrames={6}>
      {transparentIncoming ? null : <AbsoluteFill style={{background: "blue"}}/>}
      {withTone && <Html5Audio src={staticFile("tone.wav")}/>}
    </TransitionSeries.Sequence>
  </TransitionSeries>
</AbsoluteFill>;

registerRoot(() => <Composition id="DiagonalWipe" component={Scene}
  width={40} height={24} fps={20} durationInFrames={8}
  defaultProps={{direction:"from-top-left", transparentIncoming:false}}/>);
