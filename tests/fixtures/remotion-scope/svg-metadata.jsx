import React from "react";
import { AbsoluteFill, Composition, Img, registerRoot, staticFile } from "remotion";
import { getImageDimensions } from "@remotion/media-utils";

function Scene() {
  return <AbsoluteFill><Img src={staticFile("metadata-badge.svg")} style={{width:"100%",height:"100%"}} /></AbsoluteFill>;
}
registerRoot(() => <Composition id="SvgBadge" component={Scene} width={32} height={32} fps={10} durationInFrames={2}
  calculateMetadata={async () => { const {width, height} = await getImageDimensions(staticFile("metadata-badge.svg")); return {width, height}; }} />);
