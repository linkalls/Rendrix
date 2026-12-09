import React from "react";
import { AbsoluteFill, Composition, registerRoot, useCurrentFrame } from "remotion";
import { centerPath, resetPath, scalePath, translatePath } from "@remotion/paths";

type Props = { reference: string[][] | null };
const paths = [
  "m15 25h25v15h-10l-15 12z m8 5 10 0 0 7z",
  "M15 38C15 18 45 18 45 38S75 56 75 38Q75 25 90 25T109 45L103 57Z",
  "M10 20L34 16 42 48 10 37Z M45 25h28v12h-28z",
];
const frames = 36;

function Scene({ reference }: Props) {
  const i = useCurrentFrame();
  const drawn = reference?.[i] ?? [
    translatePath(resetPath(paths[0]!), 25 + i * 2.5, 20 + i * 0.75),
    centerPath(scalePath(paths[1]!, 0.5 + i / 36, 0.75 + i / 36), { x: 146, y: 107 }),
    translatePath(scalePath(paths[2]!, -1 - i / 72, 1), 241 + i / 2, 161),
  ];
  return <AbsoluteFill style={{ backgroundColor: "#151a26" }}>
    <svg width={320} height={216} viewBox="0 0 320 216">
      <path d={drawn[0]} fill="#10b8e5" />
      <path d={drawn[1]} fill="#a758f3" stroke="#fff" strokeWidth={2} />
      <path d={drawn[2]} fill="#ed6d2f" />
    </svg>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="PathTransforms" component={Scene} durationInFrames={frames}
  fps={24} width={320} height={216} defaultProps={{ reference: null }} />);
