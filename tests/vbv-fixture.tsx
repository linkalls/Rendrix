import { useCurrentFrame } from "rendrix";
import TextureFrame from "./vbv-texture";

export const config = { width: 192, height: 192, fps: 30, durationInFrames: 66 };

export default function Texture() {
  return <TextureFrame frame={useCurrentFrame()} />;
}
