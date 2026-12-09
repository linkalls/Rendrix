import React from "react";
import { AbsoluteFill, Composition, Series, registerRoot, useCurrentFrame } from "remotion";
import "./series.css";

const Scene = () => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ backgroundColor: ["red", "lime", "blue"][frame] ?? "white" }} />;
};

function Timeline({ mode }) {
  if (mode === "invalid-rate") return <Series playbackRate={0}><Series.Sequence durationInFrames={3}><Scene/></Series.Sequence></Series>;
  if (mode === "fractional-item") return <Series><Series.Sequence durationInFrames={3} playbackRate={2}><Scene/></Series.Sequence></Series>;
  if (mode === "wrapperless") return <Series><Series.Sequence durationInFrames={3} layout="none" className="series-box"><Scene/></Series.Sequence></Series>;
  return <>
    <AbsoluteFill style={{ backgroundColor: "black" }}/>
    <Series>
      <Series.Sequence durationInFrames={3} className="series-box" style={{ left: 8, top: 4 }} freeze={2}>
        <Scene/>
      </Series.Sequence>
      <Series.Sequence durationInFrames={2} offset={1} trimBefore={1} className="series-box" style={{ left: 28, top: 8 }}>
        <Scene/>
      </Series.Sequence>
    </Series>
  </>;
}
registerRoot(() => <Composition id="SeriesCards" component={Timeline} width={64} height={48} fps={10} durationInFrames={6}/>);
