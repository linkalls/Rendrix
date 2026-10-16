import { interpolate, useCurrentFrame, useVideoConfig } from "rendrix";
export const config = { width: 1280, height: 720, fps: 30, durationInFrames: 150 };
export default function Intro({ markSrc = "mark.png" }: { markSrc?: string } = {}) {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const x = interpolate(frame, [0, durationInFrames - 1], [0, 700]);
  return <div style={{ width: 1280, height: 720, background: "#101c32", color: "#f5f4ef", padding: 72, position: "relative", overflow: "hidden", fontFamily: "Roboto" }}>
    <div style={{ fontSize: 22, letterSpacing: 6, color: "#85dcb0" }}>RENDRIX / NATIVE MOTION</div>
    <h1 style={{ fontSize: 88, lineHeight: 1.05, margin: "40px 0 24px", fontWeight: 400 }}>React to video.<br />Without a browser.</h1>
    <div style={{ display: "flex", gap: 16, alignItems: "center", fontSize: 26, opacity: 0.85 }}>
      <img src={markSrc} width={48} height={48} /><span>Bun + Rust + Blitz + Vello</span>
    </div>
    <div style={{ position: "absolute", left: 72, top: 570, width: 1136, height: 6, background: "#29435a", overflow: "hidden" }}>
      <div style={{ width: x + 200, height: 6, background: "#85dcb0" }} />
    </div>
    <div style={{ position: "absolute", left: 72 + x, top: 610, width: 180, height: 46, borderRadius: 12, background: "#85dcb0", color: "#101c32", fontSize: 24, textAlign: "center", paddingTop: 8 }}>{frame} / 149</div>
  </div>;
}
