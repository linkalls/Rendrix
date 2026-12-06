import { useCurrentFrame } from "rendrix";

export const config = { width: 192, height: 192, fps: 30, durationInFrames: 66 };

export default function Texture() {
  let state = useCurrentFrame() + 101;
  const pixel = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return "#" + (state >>> 8).toString(16).padStart(6, "0");
  };
  return <svg width="192" height="192">
    {Array.from({ length: 576 }, (_, i) =>
      <rect key={i} x={i % 24 * 8} y={Math.floor(i / 24) * 8} width="8" height="8" fill={pixel()} />
    )}
  </svg>;
}
