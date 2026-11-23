import { Composition, Folder, useCurrentFrame } from "../packages/rendrix/src/index";
type Caption = { phrase: string };
function Scene({ phrase }: Caption) {
  const frame = useCurrentFrame();
  return <div style={{backgroundColor: phrase === "override" ? "#ff0000" : "#00ff00", width: "100%", height: "100%"}}>{phrase} — {frame}</div>;
}
export function root() {
  return <>
    <Composition id="Intro" component={Scene} defaultProps={{phrase:"default intro"}} width={96} height={64} fps={25} durationInFrames={4} />
    <Folder name="Examples"><Folder name="Nested">
      <Composition id="Detail" component={Scene} defaultProps={{phrase:"default detail"}} width={96} height={64} fps={25} durationInFrames={3} />
    </Folder></Folder>
  </>;
}
