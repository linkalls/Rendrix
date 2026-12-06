// Same source module is loaded by Remotion and Rendrix's scoped facade.
import {Composition, OffthreadVideo, Sequence, registerRoot, staticFile, useCurrentFrame} from "remotion";

type Config = {width: number; height: number; fps: number; durationInFrames: number; repeat: boolean};

export function registerMediaBenchmark({repeat, ...config}: Config) {
  const {width, height, fps} = config;
  const segmentFrames = fps * 3;
  // Revisit older ranges and share decoded frames between two video nodes.
  const trims = repeat ? [15, 15, 84, 78, 12, 18] : [15, 15];
  function Edit() {
    const frame = useCurrentFrame();
    const video = {position: "absolute" as const, inset: 0, width, height};
    const inset = {position: "absolute" as const, left: width * 0.75, top: 0, width: width / 4, height: height / 4};
    return <div style={{position: "relative", width, height, overflow: "hidden", background: "black"}}>
      {trims.map((trimBefore, i) => {
        const src = staticFile(i % 2 === 0 ? "clip-a.mp4" : "clip-b.mp4");
        return <Sequence key={i} from={i * segmentFrames} durationInFrames={segmentFrames}>
          <OffthreadVideo src={src} trimBefore={trimBefore} style={video} />
          {repeat && <OffthreadVideo src={src} trimBefore={trimBefore + 1} trimAfter={trimBefore + segmentFrames + 1} style={inset} muted />}
        </Sequence>;
      })}
      <div style={{position: "absolute", left: 30 + frame % 250 * 2, top: height - 114, width: 200, height: 50,
        background: "#202436", color: "#ffffff", font: "24px sans-serif"}}>
        Edit frame {frame}
      </div>
    </div>;
  }
  registerRoot(() => <Composition id="media" component={Edit} {...config} />);
}
