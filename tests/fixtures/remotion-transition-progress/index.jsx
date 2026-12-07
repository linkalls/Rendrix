import React from "react";
import {AbsoluteFill, Composition, registerRoot} from "remotion";
import {linearTiming, TransitionSeries, useTransitionProgress} from "@remotion/transitions";
import {none} from "@remotion/transitions/none";

const {Sequence, Transition, Overlay} = TransitionSeries;
const straight = linearTiming({durationInFrames: 2});
const shaped = linearTiming({durationInFrames: 2, easing: (x) => 0.25 + x * 0.5});
const cut = (timing) => <Transition presentation={none()} timing={timing}/>;

function Signal({top}) {
  const {entering, exiting, isInTransitionSeries} = useTransitionProgress();
  return <div style={{position: "absolute", left: 0, right: 0, top, height: 6,
    backgroundColor: `rgb(${Math.round(entering * 100)}, ${Math.round(exiting * 100)}, ${isInTransitionSeries ? 220 : 110})`}}/>;
}

function Bookends() {
  return <AbsoluteFill style={{background: "black"}}>
    <TransitionSeries>
      {cut(straight)}
      <Sequence durationInFrames={5}><Signal top={0}/></Sequence>
      {cut(shaped)}
      <Sequence durationInFrames={6}><Signal top={8}/></Sequence>
      {cut(straight)}
    </TransitionSeries>
    <Signal top={24}/>
  </AbsoluteFill>;
}

function Overlaid() {
  return <AbsoluteFill style={{background: "black"}}>
    <TransitionSeries>
      <Sequence durationInFrames={3}><Signal top={0}/></Sequence>
      <Overlay durationInFrames={2}><Signal top={16}/></Overlay>
      <Sequence durationInFrames={3}><Signal top={8}/></Sequence>
    </TransitionSeries>
    <Signal top={24}/>
  </AbsoluteFill>;
}

registerRoot(() => <>
  <Composition id="Bookends" component={Bookends} width={64} height={32} fps={10} durationInFrames={9}/>
  <Composition id="Overlaid" component={Overlaid} width={64} height={32} fps={10} durationInFrames={6}/>
</>);
