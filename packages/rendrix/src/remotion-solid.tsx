import type { CSSProperties } from "react";
import { Sequence } from "./index";

type NativeSolidProps = {
  width: number;
  height: number;
  color?: string;
  className?: string;
  style?: CSSProperties;
  from?: number;
  durationInFrames?: number;
  /** The native solid has no backing canvas or effects. */
  effects?: readonly unknown[];
  pixelDensity?: number;
};

/** Render an unfiltered fill as native SVG, without a browser canvas. */
export function Solid({ width, height, color = "transparent", style, className,
  from = 0, durationInFrames, effects, pixelDensity = 1, ...unsupported }: NativeSolidProps) {
  if (Object.keys(unsupported).length) {
    throw new Error("Unsupported Solid props: " + Object.keys(unsupported).join(", "));
  }
  if ((effects !== undefined && (!Array.isArray(effects) || effects.length !== 0)) || pixelDensity !== 1) {
    throw new Error("Solid canvas effects and non-default pixelDensity are not supported by the native renderer");
  }
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("Solid width and height must be positive integers");
  }
  // Validate that fill is a plain CSS color, not an SVG paint-server URL.
  if (typeof color !== "string" || !Bun.color(color, "{rgba}")) {
    throw new Error("Solid requires a supported CSS fill color");
  }
  return <Sequence from={from} durationInFrames={durationInFrames} layout="none">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none" className={className} style={style}>
      <rect width={width} height={height} fill={color} />
    </svg>
  </Sequence>;
}
