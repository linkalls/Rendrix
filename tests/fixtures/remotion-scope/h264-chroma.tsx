import React from "react";
import { Composition, registerRoot } from "remotion";
import ChromaStripes from "../h264-chroma";

registerRoot(() => <>
  <Composition id="Even" component={ChromaStripes} width={64} height={32} fps={30} durationInFrames={2} />
  <Composition id="OddHeight" component={ChromaStripes} width={64} height={33} fps={30} durationInFrames={2} />
  <Composition id="OddBoth" component={ChromaStripes} width={65} height={33} fps={30} durationInFrames={2} />
</>);
