import React from "react";
import { AbsoluteFill, Composition, Folder, registerRoot, useCurrentFrame } from "remotion";
import { interpolatePath, interpolatePaths } from "@remotion/paths";
import { times, shapes, keyframeOptions } from "./path-keyframes-data";

export const pairs = [
  ["m18 25 h80 v80 h-80 z m22 22 h35 v36 h-35 z", "M28 14L117 34 101 107 13 92Z M46 37 L83 46 79 81 37 73 Z"],
  ["M128 32 Q139 2 158 27 T200 20 C218 14 235 24 244 49", "m130 40 q16 29 31 5 t41 6 c15 10 28 -10 43 -15"],
  ["M126 96C139 37 154 127 170 102 S207 47 231 107 Z", "M126 70 C142 43 155 72 175 108 S213 84 234 70 Z"],
] as const;
export const frames = 24;

type Props = { referencePaths?: string[][] };
function Scene({ referencePaths }: Props) {
  const frame = useCurrentFrame();
  const t = frame / (frames - 1);
  const d = referencePaths?.[frame] ?? pairs.map(([from, to]) => interpolatePath(t, from, to));
  return <AbsoluteFill style={{ backgroundColor: "#10242a" }}>
    <svg width={256} height={128} viewBox="0 0 256 128">
      <path d={d[0]} fill="#2d9bcb" fillRule="evenodd" />
      <path d={d[1]} stroke="#ffac63" strokeWidth={4} fill="none" />
      <path d={d[2]} stroke="#a6f2df" strokeWidth={3} fill="#326450" />
    </svg>
  </AbsoluteFill>;
}

type KeyframeProps = { referencePaths?: string[] };
function Keyframes({ referencePaths }: KeyframeProps) {
  const frame = useCurrentFrame();
  const d = referencePaths?.[frame] ?? interpolatePaths(frame - 2, times, shapes, keyframeOptions);
  return <AbsoluteFill style={{ backgroundColor: "#201632" }}>
    <svg width={128} height={96} viewBox="0 0 128 96">
      <path d={d} fill="#ffd09b" stroke="#f483ac" strokeWidth={2} fillRule="evenodd" />
    </svg>
  </AbsoluteFill>;
}

registerRoot(() => <Folder name="SVG">
  <Composition id="PathMorph" component={Scene} defaultProps={{} as Props}
    width={256} height={128} fps={30} durationInFrames={frames} />
  <Composition id="PathKeyframes" component={Keyframes} defaultProps={{} as KeyframeProps}
    width={128} height={96} fps={30} durationInFrames={28} />
</Folder>);
