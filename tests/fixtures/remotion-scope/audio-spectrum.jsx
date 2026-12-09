import React from "react";
import { AbsoluteFill, Audio, Composition, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { useAudioData, visualizeAudio } from "@remotion/media-utils";

function AudioSpectrum() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const src = staticFile("tones.wav");
  const data = useAudioData(src, { sampleRate: 8000 });
  if (!data) return null;
  const bins = visualizeAudio({
    audioData: data, fps, frame: frame + .5, numberOfSamples: 16, smoothing: false,
  });
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    <Audio src={src} />
    {bins.map((amplitude, i) => <div key={i} style={{
      position: "absolute", width: 6, left: i * 8 + 1, bottom: 0,
      height: Math.round(amplitude * 160), backgroundColor: "#fff",
    }} />)}
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="AudioSpectrum" component={AudioSpectrum}
  width={128} height={56} fps={4} durationInFrames={4}
/>);
