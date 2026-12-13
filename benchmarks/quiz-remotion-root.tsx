import { useEffect, useState } from "react";
import { cancelRender, Composition, continueRender, delayRender, Html5Audio, registerRoot, staticFile, useCurrentFrame } from "remotion";
import { QuizVisual, quizConfig, quizRunSpec } from "./quiz-workload";

function Scene(_props: { repeats: number }) {
  const frame = useCurrentFrame();
  const [handle] = useState(() => delayRender("Load the shared IPA Gothic font"));
  useEffect(() => {
    document.fonts.load("42px IPAGothic", "問題漢字").then(fonts => {
      if (!fonts.length) throw new Error("IPA Gothic was not loaded");
      continueRender(handle);
    }).catch(cancelRender);
  }, [handle]);
  return <>
    <style>{`@font-face{font-family:IPAGothic;src:url('${staticFile("ipag.ttf")}') format('truetype')}html,body{margin:0;overflow:hidden}`}</style>
    <QuizVisual frame={frame}/>
    <Html5Audio src={staticFile("cues.wav")}/>
  </>;
}
registerRoot(() => <Composition id="Quiz" component={Scene} {...quizConfig} defaultProps={{ repeats: 1 }}
  calculateMetadata={({ props }) => ({ durationInFrames: quizRunSpec(props.repeats).config.durationInFrames })}/>);
