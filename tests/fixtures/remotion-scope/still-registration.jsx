import React from "react";
import { AbsoluteFill, Folder, Still, registerRoot, useCurrentFrame, useVideoConfig } from "remotion";

function Card({ color }) {
  const { fps, durationInFrames } = useVideoConfig();
  const frame = useCurrentFrame();
  return <AbsoluteFill>
    <div style={{ position: "absolute", top: 3, left: 4, width: 12, height: 8,
      backgroundColor: frame === 0 && durationInFrames === 1 && fps === 1 ? color : "#f0f" }}/>
  </AbsoluteFill>;
}

registerRoot(() => <Folder name="Cards">
  <Still id="Card" component={Card} width={32} height={24} defaultProps={{ color: "#f00", size: 32 }}
    calculateMetadata={async ({ props }) => ({
      width: props.size, props: { ...props, color: props.color ?? "#f00" },
    })}/>
</Folder>);
