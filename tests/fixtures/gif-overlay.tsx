import { AudioClip, useCurrentFrame } from "rendrix";

export const config = { width: 49, height: 25, fps: 30, durationInFrames: 4 };
export default function GifOverlay() {
  const frame = useCurrentFrame();
  return <>
    <div style={{position:"absolute", top:0, left: frame % 2 ? 16 : 0, width: 15, height: 15,
      backgroundColor: frame % 2 ? "rgba(0,0,255,0.75)" : "rgba(255,0,0,0.75)"}} />
    <div style={{position:"absolute", top:0, left:32, width:15, height:15, backgroundColor:"#00ff00"}} />
    <div style={{position:"absolute", top:17, left:0, width:15, height:7, backgroundColor:"rgba(255,0,0,0.25)"}} />
    <AudioClip durationInFrames={4} src="https://invalid.test/must-not-be-opened.mp3" />
  </>;
}
