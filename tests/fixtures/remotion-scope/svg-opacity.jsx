import React from "react";
import { Composition, registerRoot } from "remotion";

const box = (left) => ({ position: "absolute", left, top: 0 });
const square = <rect width="10" height="10" fill="blue" />;
function Scene() {
  return <>
    <svg width="10" height="10" style={{ ...box(0), opacity: 0.5 }}>{square}</svg>
    <svg width="10" height="10" style={box(10)} opacity="50%">{square}</svg>
    <div style={{ ...box(20), opacity: 0.5 }}><svg width="10" height="10">{square}</svg></div>
    <svg width="10" height="10" style={box(30)}><rect width="10" height="10" fill="blue" opacity="0.5" /></svg>
    <svg width="10" height="10" style={{ ...box(40), opacity: 1 }} opacity="0.3">{square}</svg>
    <svg width="10" height="10" style={{ ...box(50), opacity: 0.5 }}><rect width="10" height="10" fill="blue" opacity="0.5" /></svg>
    <style>{".outer-opacity { opacity: .5; }"}</style>
    <svg width="10" height="10" className="outer-opacity" style={box(60)} opacity="0.3">{square}</svg>
    <svg width="10" height="10" style={{ ...box(70), opacity: 0 }} opacity="0.8">{square}</svg>
  </>;
}
registerRoot(() => <Composition id="SvgOpacity" component={Scene} width={80} height={16} fps={30} durationInFrames={1} />);
