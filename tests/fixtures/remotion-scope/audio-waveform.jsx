import React from "react";
import { AbsoluteFill, Audio, Composition, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { getAudioData, useAudioData, visualizeAudioWaveform } from "@remotion/media-utils";

const options = { sampleRate: 8000 };
const source = () => staticFile("wave.wav");

function Scene() {
  const { fps, height } = useVideoConfig();
  const frame = useCurrentFrame();
  const data = useAudioData(source(), options);
  if (!data) return null;
  const amplitudes = visualizeAudioWaveform({
    audioData: data, fps, frame: frame + 0.5, windowInSeconds: 1 / fps, numberOfSamples: 4,
  });
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    <Audio src={source()} />
    {amplitudes.map((amplitude, i) => <div key={i} style={{
      backgroundColor: "#fff", position: "absolute", bottom: 0, left: i * 16 + 2,
      width: 12, height: Math.round(Math.abs(amplitude) * height),
    }} />)}
  </AbsoluteFill>;
}

registerRoot(() => <Composition
  id="LocalWaveform" component={Scene} width={64} height={40} fps={4} durationInFrames={4}
  calculateMetadata={async () => ({
    durationInFrames: Math.round(4 * (await getAudioData(source(), options)).durationInSeconds),
  })}
/>);
