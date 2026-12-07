import React from "react";
import { cancelRender, Composition, registerRoot, useCurrentFrame } from "remotion";

function Scene({ mode }) {
  const frame = useCurrentFrame();
  if (frame === 1 && mode === "error") cancelRender(new Error("authored frame error"));
  if (frame === 1 && mode === "text") cancelRender("authored frame text");
  return <div style={{ width: "100%", height: "100%", backgroundColor: "#004488" }} />;
}

async function calculateMetadata({ props }) {
  await Promise.resolve();
  if (props.mode === "metadata") cancelRender(new Error("authored metadata error"));
  return { props };
}

function Root() {
  return <Composition id="Cancel" component={Scene} defaultProps={{ mode: "ok" }}
    calculateMetadata={calculateMetadata} width={32} height={24} durationInFrames={3} fps={30} />;
}
registerRoot(Root);
