import { Composition, Furigana } from "rendrix";

export const config = { width: 480, height: 200, fps: 30, durationInFrames: 1 };

export default function Scene({ font = "IPA Gothic", gap = 8 }: { font?: string; gap?: number }) {
  return <div style={{
    padding: 20, fontFamily: font, fontSize: 40, lineHeight: 1.2,
    background: "white", color: "#0022bb",
  }}>
    前<Furigana reading="こくぶんじ" readingColor="#cc0033" gap={gap}>国分寺</Furigana>後
  </div>;
}

export const root = () => <Composition id="Furigana" component={Scene} {...config} defaultProps={{ gap: 8, font: "IPA Gothic" }} />;
