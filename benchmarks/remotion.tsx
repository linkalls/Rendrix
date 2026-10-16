import { Composition, registerRoot, useCurrentFrame, staticFile } from "remotion";
import Intro, { config } from "../examples/intro";
import { FrameProvider } from "rendrix";
function Video() {
  const frame = useCurrentFrame();
  return <FrameProvider {...config} frame={frame}>
    <style>{`@font-face{font-family:Roboto;src:url('${staticFile("Roboto.ttf")}')}html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}`}</style>
    <Intro markSrc={staticFile("mark.png")} />
  </FrameProvider>;
}
registerRoot(() => <Composition id="Intro" component={Video} width={config.width} height={config.height} fps={config.fps} durationInFrames={config.durationInFrames} />);
