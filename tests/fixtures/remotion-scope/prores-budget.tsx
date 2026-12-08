import React from "react";
import { Composition, registerRoot } from "remotion";

function Texture() {
  let state = 1;
  return <svg width={192} height={128}>
    {Array.from({ length: 96 * 64 }, (_, index) => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return <rect key={index} x={index % 96 * 2} y={Math.floor(index / 96) * 2}
        width={2} height={2} fill={`#${(state >>> 8).toString(16).padStart(6, "0")}`} />;
    })}
  </svg>;
}

registerRoot(() => <Composition id="Texture" component={Texture} width={192} height={128} fps={30} durationInFrames={1} />);
