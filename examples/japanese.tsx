import { AbsoluteFill, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig } from "rendrix";
const fontPath = process.env.RENDRIX_JAPANESE_FONT ?? (process.platform === "win32" ? "C:/Windows/Fonts/YuGothM.ttc" : undefined);
if (!fontPath) throw new Error("Set RENDRIX_JAPANESE_FONT to a local Japanese font file");
export const fonts = [fontPath];
export const config = { width: 1280, height: 720, fps: 30, durationInFrames: 150 };
function Title() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = spring({ frame, fps, config: { damping: 20 } });
  return <AbsoluteFill style={{ justifyContent: "center", padding: 80, opacity: interpolate(frame, [0, 15, 115, 129], [0, 1, 1, 0]),
    transform: `translateY(${(1 - progress) * 50}px)` }}>
    <h1 style={{ fontSize: 64, fontWeight: 400 }}>日本語の動画レンダリング</h1>
    <div style={{ display: "flex", gap: 20, alignItems: "center", fontSize: 28 }}>
      <img src="mark.png" width={48} height={48} /><span>ローカルフォント / Bun + Rust</span>
    </div>
  </AbsoluteFill>;
}
export default function Japanese() {
  return <AbsoluteFill style={{ background: "#101c32", color: "#f5f4ef", overflow: "hidden", fontFamily: "Roboto, 'Yu Gothic'" }}>
    <Sequence from={10} durationInFrames={130}><Title /></Sequence>
  </AbsoluteFill>;
}
