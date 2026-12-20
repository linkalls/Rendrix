import type { CSSProperties } from "react";
import { Sequence } from "./index";
import { edgeCropPath, type EdgeCrop } from "./edge-crop";

type NativeSolidProps = EdgeCrop & {
  width: number;
  height: number;
  color?: string;
  className?: string;
  style?: CSSProperties;
  from?: number;
  hidden?: boolean;
  durationInFrames?: number;
  playbackRate?: number;
  /** The native solid has no backing canvas or effects. */
  effects?: readonly unknown[];
  pixelDensity?: number;
};

/** Render an unfiltered fill as a native styled box, without a canvas. */
export function Solid({ width, height, color = "transparent", style, className,
  from = 0, durationInFrames, playbackRate = 1, hidden = false, effects, pixelDensity = 1,
  cropLeft, cropRight, cropTop, cropBottom, ...unsupported }: NativeSolidProps) {
  if (Object.keys(unsupported).length) {
    throw new Error("Unsupported Solid props: " + Object.keys(unsupported).join(", "));
  }
  if ((effects !== undefined && (!Array.isArray(effects) || effects.length !== 0)) || pixelDensity !== 1) {
    throw new Error("Solid canvas effects and non-default pixelDensity are not supported by the native renderer");
  }
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("Solid width and height must be positive integers");
  }
  // Do not let an authored background silently replace the solid pixel layer.
  if (style && Object.keys(style).some(key => /^background/i.test(key))) {
    throw new Error("Solid style background layers are not supported; use its color prop");
  }
  if (typeof color !== "string" || !Bun.color(color, "{rgba}")) {
    throw new Error("Solid requires a supported CSS fill color");
  }
  const clipPath = edgeCropPath("Solid", { cropLeft, cropRight, cropTop, cropBottom });
  if (clipPath && style?.clipPath && style.clipPath !== "none") {
    throw new Error("Solid crop cannot be combined with an inline clipPath");
  }
  if (hidden) return null;
  return <Sequence from={from} durationInFrames={durationInFrames} playbackRate={playbackRate} layout="none">
    <span className={className} style={{ display: "inline-block", width, height, ...style, backgroundColor: color, ...(clipPath ? { clipPath } : {}) }} />
  </Sequence>;
}
