// Benchmark adapter only. No Remotion code is imported by the production engine.
import { Composition, registerRoot, OffthreadVideo, Audio, Sequence as BrowserSequence, Img,
  useCurrentFrame as useBrowserFrame, staticFile, delayRender, continueRender } from "remotion";
import { useEffect, useState } from "react";
import { FrameProvider, useCurrentFrame, type VideoClipProps, type AudioClipProps } from "rendrix";
import Showcase,{config} from "../examples/production-showcase/scene";
const source=(src:string)=>staticFile(src.replace(/^\.\//,""));
function Video({src,from=0,durationInFrames,style,trimStart,playbackRate}:VideoClipProps) {
  const local=useCurrentFrame(),global=useBrowserFrame();
  return <BrowserSequence from={global-local+from} durationInFrames={durationInFrames} layout="none">
    <OffthreadVideo src={source(src)} muted style={style} trimBefore={trimStart?trimStart.numerator/trimStart.denominator*30:0} playbackRate={playbackRate?playbackRate.numerator/playbackRate.denominator:1}/>
  </BrowserSequence>;
}
function Sound({src,from=0,durationInFrames,volume=1,muted=false,fadeInFrames=0,fadeOutFrames=0,trimStart}:AudioClipProps){
  const local=useCurrentFrame(),global=useBrowserFrame();
  return <BrowserSequence from={global-local+from} durationInFrames={durationInFrames} layout="none"><Audio src={source(src)} muted={muted}
    trimBefore={trimStart?trimStart.numerator/trimStart.denominator*30:0}
    volume={frame=>Math.max(0,Math.min(1,fadeInFrames?frame/fadeInFrames:1))*Math.max(0,Math.min(1,fadeOutFrames?(durationInFrames-frame)/fadeOutFrames:1))*(typeof volume==="function"?volume(frame):volume)}/></BrowserSequence>;
}
function BrowserShowcase(){
  const frame=useBrowserFrame();
  const [handle]=useState(()=>delayRender("Load identical local benchmark fonts"));
  useEffect(()=>{Promise.all([document.fonts.load("42px ShowcaseCJK"),document.fonts.load("30px Roboto")]).then(()=>continueRender(handle));},[handle]);
  return <FrameProvider {...config} frame={frame}>
    <style>{`@font-face{font-family:ShowcaseCJK;src:url('${staticFile("CJK.ttc")}');font-weight:400}@font-face{font-family:Roboto;src:url('${staticFile("Roboto.ttf")}')}html,body{margin:0;width:1080px;height:1920px;background:#fff;font-family:Roboto}*{box-sizing:border-box}`}</style>
    {/* Img loads are awaited explicitly by Remotion before screenshots. */}
    {[0,1,2].map(i=><Img key={i} src={staticFile(`assets/photo-${i}.png`)} style={{display:"none"}}/>)}
    <Showcase Video={Video} Audio={Sound} family="ShowcaseCJK" image={source}/>
  </FrameProvider>;
}
registerRoot(()=> <Composition id="Production" component={BrowserShowcase} {...config}/>);
