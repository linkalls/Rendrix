// Benchmark bridge only. Production Rendrix never imports Remotion or a browser.
import { Composition, registerRoot, useCurrentFrame, useVideoConfig, staticFile, delayRender, continueRender } from "remotion";
import { useEffect, useState } from "react";
import Intro, { config } from "../examples/intro";
import { FrameProvider } from "rendrix";
function Video() {
  const frame = useCurrentFrame();
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const [handle] = useState(() => delayRender("Load benchmark font"));
  useEffect(() => { document.fonts.ready.then(() => continueRender(handle)); }, [handle]);
  return <FrameProvider width={width} height={height} fps={fps} durationInFrames={durationInFrames} frame={frame}>
    <style>{`@font-face{font-family:Roboto;src:url('${staticFile("Roboto.ttf")}')}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}`}</style>
    <div style={{ transform: `scale(${width / 1280})`, transformOrigin: "top left", width: 1280, height: 720 }}>
      <Intro markSrc={staticFile("mark.png")} />
    </div>
  </FrameProvider>;
}
registerRoot(() => <Composition id="Intro" component={Video} {...config} />);
