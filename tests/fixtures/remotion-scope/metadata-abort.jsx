import React from "react";
import { writeFileSync } from "node:fs";
import { AbsoluteFill, Composition, registerRoot } from "remotion";

function Scene() {
  return <AbsoluteFill style={{ backgroundColor: "#abcdef" }} />;
}

function calculateMetadata({ props, abortSignal }) {
  if (!props.marker) return {};
  abortSignal.addEventListener("abort", () => writeFileSync(props.marker + ".abort", "observed"), { once: true });
  writeFileSync(props.marker, "started");
  // Simulate a stalled operation that observes abort but doesn't settle on it.
  return new Promise(() => {});
}

registerRoot(() => <Composition id="Abortable" component={Scene}
  width={64} height={48} fps={10} durationInFrames={2} calculateMetadata={calculateMetadata} />);
