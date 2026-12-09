import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { getSubpaths, normalizePath, reversePath, evolvePath } from "@remotion/paths";

export const source = "m20 18h74v56h-74z m20 16h34v24h-34z m95 -12c9 -23 25 -10 32 8s27 19 39 -3l10 29";
type Props = { comparison?: boolean };
function Scene({ comparison }: Props) {
  const f = useCurrentFrame();
  const simple = "M14 97L45 82 78 97 100 81 139 96";
  const outline = comparison ? "M139 96L100 81 78 97 45 82 14 97" : reversePath(simple);
  const blue = comparison ? source : normalizePath(source);
  const contours = comparison
    ? ["M20 18h74v56h-74z", "M40 34h34v24h-34z", "M135 22c9 -23 25 -10 32 8s27 19 39 -3l10 29"]
    : getSubpaths(source);
  return <AbsoluteFill style={{ backgroundColor: "#10242a" }}>
    <svg width={240} height={120} viewBox="0 0 240 120">
      <path d={blue} fill="#2d9bcb" fillRule="evenodd" />
      {contours.slice(2).map((d, i) => <path key={i} d={d} fill="none" strokeWidth={2} stroke="#9fe2ed" />)}
      <path d={outline} fill="none" strokeWidth={5} stroke="#fc9365" {...evolvePath(f / 17, outline)} />
    </svg>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="PathContours" width={240} height={120} fps={30}
  durationInFrames={18} component={Scene} defaultProps={{ comparison: false }} />);
