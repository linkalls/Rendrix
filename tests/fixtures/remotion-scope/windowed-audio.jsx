import React from "react";
import { AbsoluteFill, Composition, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { useWindowedAudioData, visualizeAudio } from "@remotion/media-utils";

function WindowedAudio({ filename }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const sourceFrame = 3600 * fps + frame + .5;
  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: staticFile(filename), frame: sourceFrame, fps, windowInSeconds: .5, channelIndex: 1,
  });
  if (!audioData) return null;
  const bins = visualizeAudio({ audioData, fps, frame: sourceFrame, numberOfSamples: 16, smoothing: false, dataOffsetInSeconds });
  return <AbsoluteFill style={{ backgroundColor: "#000" }}>
    {bins.map((amplitude, i) => <div key={i} style={{
      position: "absolute", width: 6, left: i * 8 + 1, bottom: 0,
      height: Math.round(amplitude * 160), backgroundColor: "#fff",
    }} />)}
  </AbsoluteFill>;
}

registerRoot(() => <>
  <Composition id="WindowedAudio" component={WindowedAudio} width={128} height={56}
    fps={4} durationInFrames={4} defaultProps={{ filename: "long.wav" }} />
  <Composition id="WindowedFlac" component={WindowedAudio} width={128} height={56}
    fps={4} durationInFrames={4} defaultProps={{ filename: "long.flac" }} />
  <Composition id="WindowedMp3" component={WindowedAudio} width={128} height={56}
    fps={4} durationInFrames={4} defaultProps={{ filename: "long.mp3" }} />
</>);
