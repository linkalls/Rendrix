import React from "react";
import { AbsoluteFill, Composition, registerRoot, useVideoConfig } from "remotion";

function Scene({ color }) {
  const { width, durationInFrames } = useVideoConfig();
  const checkedColor = width === 80 && durationInFrames === 3 ? color : "#0000ff";
  return <AbsoluteFill style={{ backgroundColor: checkedColor }} />;
}

async function calculateMetadata({ defaultProps, props, compositionId, isRendering, abortSignal }) {
  await Promise.resolve();
  if (compositionId !== "Dynamic" || defaultProps.frames !== 2
      || defaultProps.color !== "#00ff00" || abortSignal.aborted) throw Error("invalid metadata context");
  return {
    width: props.invalid ? 81 : isRendering ? 80 : 64,
    durationInFrames: props.frames,
    props: { color: props.color },
  };
}

function Root() {
  return <Composition id="Dynamic" component={Scene} height={48} fps={10}
    defaultProps={{ frames: 2, color: "#00ff00" }} calculateMetadata={calculateMetadata} />;
}

registerRoot(Root);
