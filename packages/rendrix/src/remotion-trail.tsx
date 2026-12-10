import { useContext, type ReactNode } from "react";
import { AbsoluteFill, TrailVisualSample, useCurrentFrame, useRemotionVideoConfig } from "./index";
import { TrailLayerBudget } from "./trail-context";

export type TrailProps = { children?: ReactNode; layers: number; lagInFrames: number; trailOpacity: number };

/** Scoped, native trail for authored graphics. */
export function Trail({ children, layers, lagInFrames, trailOpacity }: TrailProps) {
  const frame = useCurrentFrame();
  const { durationInFrames } = useRemotionVideoConfig();
  const outer = useContext(TrailLayerBudget);
  if (!Number.isSafeInteger(layers) || layers < 0 || layers > 128) {
    throw new RangeError("Trail layers must be an integer from 0 to 128");
  }
  if (!Number.isFinite(trailOpacity) || trailOpacity < 0 || trailOpacity > 1) {
    throw new RangeError("Trail trailOpacity must be between 0 and 1");
  }
  if (!Number.isFinite(lagInFrames) || Math.abs(lagInFrames) > 1_000_000) {
    throw new RangeError("Trail lagInFrames must be a finite number within ±1,000,000");
  }
  // The furthest copy has zero opacity. Do no visual or audio work for it.
  if (layers <= 1 || trailOpacity === 0) return <AbsoluteFill>{children}</AbsoluteFill>;
  const copies = (outer || 1) * layers;
  if (copies > 256) throw new RangeError("Nested Trail exceeds 256 visual samples per output frame");
  const samples: ReactNode[] = [];
  for (let delay = layers - 1; delay > 0; delay--) {
    const sampleFrame = Math.max(0, Math.min(durationInFrames - 1, frame - delay * lagInFrames));
    const opacity = trailOpacity - (delay / layers) * trailOpacity;
    samples.push(<AbsoluteFill key={delay} style={{ opacity }}>
      <TrailVisualSample frame={sampleFrame}>{children}</TrailVisualSample>
    </AbsoluteFill>);
  }
  return <AbsoluteFill><TrailLayerBudget.Provider value={copies}>
    {samples}{children}
  </TrailLayerBudget.Provider></AbsoluteFill>;
}
