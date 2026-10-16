import { useCurrentFrame } from "rendrix";
export const config = { width: 320, height: 180, fps: 30, durationInFrames: 4 };
export default function Fixture() {
  const frame = useCurrentFrame();
  return <div style={{ width:320, height:180, background:"#102030", color:"white", fontSize:32 }}>
    Frame {frame}<div style={{ position:"absolute", left:frame*20, top:70, width:60, height:60, background:"red", opacity:.5 }} />
  </div>;
}
