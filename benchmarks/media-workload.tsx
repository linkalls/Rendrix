// Same source module is loaded by Remotion and Rendrix's scoped facade.
import {Composition, OffthreadVideo, Sequence, registerRoot, staticFile, useCurrentFrame} from "remotion";

const config = {width: 1280, height: 720, fps: 30, durationInFrames: 180};
function Edit() {
  const frame = useCurrentFrame();
  const video = {position: "absolute" as const, inset: 0, width: 1280, height: 720};
  return <div style={{position: "relative", width: 1280, height: 720, overflow: "hidden", background: "black"}}>
    <Sequence from={0} durationInFrames={90}>
      <OffthreadVideo src={staticFile("clip-a.mp4")} trimBefore={15} style={video} />
    </Sequence>
    <Sequence from={90} durationInFrames={90}>
      <OffthreadVideo src={staticFile("clip-b.mp4")} trimBefore={15} style={video} />
    </Sequence>
    <div style={{position: "absolute", left: 30 + frame * 2, top: 606, width: 200, height: 50,
      background: "#202436", color: "#ffffff", font: "24px sans-serif"}}>
      Edit frame {frame}
    </div>
  </div>;
}
registerRoot(() => <Composition id="media" component={Edit} {...config} />);
