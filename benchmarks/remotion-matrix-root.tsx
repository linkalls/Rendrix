// Benchmark bridge only. Production Rendrix never imports Remotion or a browser.
import { Composition, registerRoot, useCurrentFrame, useVideoConfig, staticFile, delayRender, continueRender, Img } from "remotion";
import { useEffect, useState } from "react";
import type { ImgHTMLAttributes } from "react";
import Intro, { config } from "../examples/intro";
import { FrameProvider } from "rendrix";
import { WorkloadVideo, type Workload } from "./workloads";
function BenchmarkImage(props: ImgHTMLAttributes<HTMLImageElement>) {
  return <Img {...props} src={props.src!} />;
}
function Video({ kind }: { kind?: Workload }) {
  const frame = useCurrentFrame();
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const [handle] = useState(() => delayRender("Load benchmark font"));
  useEffect(() => { document.fonts.ready.then(() => continueRender(handle)); }, [handle]);
  return <FrameProvider width={width} height={height} fps={fps} durationInFrames={durationInFrames} frame={frame}>
    <style>{`@font-face{font-family:Roboto;src:url('${staticFile("Roboto.ttf")}')}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}`}</style>
    <div style={{ transform: `scale(${width / 1280})`, transformOrigin: "top left", width: 1280, height: 720 }}>
      {kind ? <WorkloadVideo kind={kind} asset={i => staticFile(`photo-${i}.png`)} Image={BenchmarkImage} /> : <Intro markSrc={staticFile("mark.png")} />}
    </div>
  </FrameProvider>;
}
registerRoot(() => <>
  <Composition id="Intro" component={Video} {...config} />
  <Composition id="typography" component={() => <Video kind="typography" />} {...config} />
  <Composition id="gallery" component={() => <Video kind="gallery" />} {...config} />
  <Composition id="dashboard" component={() => <Video kind="dashboard" />} {...config} durationInFrames={450} />
</>);
