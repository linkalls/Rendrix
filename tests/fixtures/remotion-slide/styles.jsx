import React from "react";
import {AbsoluteFill, Composition, registerRoot} from "remotion";
import {TransitionSeries, linearTiming} from "@remotion/transitions";
import {slide} from "@remotion/transitions/slide";

function Scenes({overrideTransform}) {
  return <AbsoluteFill style={{background: "#000"}}>
    <TransitionSeries>
      <TransitionSeries.Sequence durationInFrames={6}>
        <div style={{position: "absolute", left: 0, right: 0, top: 8, bottom: 0, background: "#ff0000"}}/>
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition timing={linearTiming({durationInFrames: 4})} presentation={slide({
        direction: "from-right",
        exitStyle: {backgroundColor: "#ffff00"},
        enterStyle: {backgroundColor: "#00ff00", ...(overrideTransform ? {transform: "translateX(0px)"} : {})},
      })}/>
      <TransitionSeries.Sequence durationInFrames={6}>
        <div style={{position: "absolute", left: 0, right: 0, top: 8, bottom: 0, background: "#0000ff"}}/>
      </TransitionSeries.Sequence>
    </TransitionSeries>
  </AbsoluteFill>;
}

const colorSlide = (enter, exit) => slide({
  direction: "from-right", enterStyle: {background: enter}, exitStyle: {background: exit},
});
function Middle() {
  return <AbsoluteFill style={{background: "black"}}>
    <TransitionSeries>
      <TransitionSeries.Sequence durationInFrames={4}>{null}</TransitionSeries.Sequence>
      <TransitionSeries.Transition timing={linearTiming({durationInFrames: 2})} presentation={colorSlide("lime", "yellow")}/>
      <TransitionSeries.Sequence durationInFrames={6}>{null}</TransitionSeries.Sequence>
      <TransitionSeries.Transition timing={linearTiming({durationInFrames: 2})} presentation={colorSlide("cyan", "magenta")}/>
      <TransitionSeries.Sequence durationInFrames={4}>{null}</TransitionSeries.Sequence>
    </TransitionSeries>
  </AbsoluteFill>;
}

registerRoot(() => <>
  <Composition id="SlideStyles" component={Scenes} durationInFrames={8} fps={10} width={64} height={32}
    defaultProps={{overrideTransform: false}}/>
  <Composition id="SlideOverride" component={Scenes} durationInFrames={8} fps={10} width={64} height={32}
    defaultProps={{overrideTransform: true}}/>
  <Composition id="Middle" component={Middle} durationInFrames={10} fps={10} width={64} height={32}/>
</>);
