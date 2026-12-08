import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { createSmoothSvgPath, useAudioData, visualizeAudioWaveform } from "@remotion/media-utils";

function WaveformCurve() {
  const { fps, width, height } = useVideoConfig();
  const frame = useCurrentFrame();
  const data = useAudioData(staticFile("wave.wav"), { sampleRate: 8000 });
  if (!data) return null;
  const amplitudes = visualizeAudioWaveform({
    audioData: data, fps, frame: frame + .5, windowInSeconds: 1 / fps, numberOfSamples: 4,
  });
  const points = amplitudes.map((amplitude, i) => ({ x: 12 + i * 24, y: height / 2 + amplitude * 24 }));
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    <svg width={width} height={height} style={{ display: "block" }}>
      <path d={createSmoothSvgPath({ points })} fill="none" stroke="#fff" strokeWidth={3} />
    </svg>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="WaveformCurve" component={WaveformCurve}
  width={96} height={48} fps={4} durationInFrames={4}
/>);
