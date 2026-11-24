import { AbsoluteFill, useCurrentFrame } from "rendrix";

const font = process.env.RENDRIX_JAPANESE_FONT;
if (!font) throw new Error("RENDRIX_JAPANESE_FONT must identify a local Japanese font");
export const fonts = [font];
export const config = { width: 640, height: 360, fps: 29, durationInFrames: 1740 };
const marks = [17, 871, 1717] as const;
const captions = ["起点　日本語字幕", "中間　音声と映像", "終点　六十秒"] as const;

export default function JapaneseSyncFixture() {
  const frame = useCurrentFrame();
  const cue = marks.findIndex(start => frame >= start && frame < start + 3);
  const segment = frame < marks[1] ? 0 : frame < marks[2] ? 1 : 2;
  return <AbsoluteFill style={{ backgroundColor: "#101c32", color: "#ffffff", fontSize: 36 }}>
    <div style={{ position: "absolute", left: 0, top: 0, width: 48, height: 48, backgroundColor: cue >= 0 ? "#f0d030" : "#14284c" }} />
    <div style={{ position: "absolute", left: 120, top: 135, width: 460, height: 90, fontFamily: '"Noto Sans CJK JP", sans-serif' }}>{captions[segment]}</div>
  </AbsoluteFill>;
}
