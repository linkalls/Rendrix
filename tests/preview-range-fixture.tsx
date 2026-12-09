import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "rendrix";

export const config = { width: 32, height: 32, fps: 10, durationInFrames: 20 };

export default function PreviewRangeFixture() {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  return <AbsoluteFill style={{ background: durationInFrames !== 20 ? "white" :
    frame < 10 ? "red" : frame < 15 ? "lime" : "blue" }} />;
}
