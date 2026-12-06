import React from "react";
import { AbsoluteFill, Composition, registerRoot } from "remotion";

const profile = process.env.REMOTION_RENDRIX_ENV_PROFILE || "Default";
function Scene() {
  return <AbsoluteFill style={{ backgroundColor: process.env.REMOTION_RENDRIX_ENV_COLOR || "#000000" }} />;
}
function Root() {
  return <Composition id={profile} component={Scene} fps={30} height={16}
    width={16} durationInFrames={1}
    calculateMetadata={() => ({ width: Number(process.env.REMOTION_RENDRIX_ENV_WIDTH || "16") })} />;
}
registerRoot(Root);
