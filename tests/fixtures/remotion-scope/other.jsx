import React from "react";
import { registerRoot, Composition } from "remotion";
const Scene = () => null;
registerRoot(() => <Composition id="Other" component={Scene}
  width={64} height={64} fps={30} durationInFrames={1} />);
