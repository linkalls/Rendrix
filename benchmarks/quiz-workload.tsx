import type { CSSProperties } from "react";

export const quizConfig = { width: 1280, height: 720, fps: 30, durationInFrames: 630 };
export const quizCueSeconds = [0.2, 6.2, 7.2, 13.2, 14.2, 20.2] as const;

export function quizRunSpec(repeats: number) {
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 4) throw new Error("Quiz repeats must be an integer from 1 to 4");
  const seconds = quizConfig.durationInFrames / quizConfig.fps;
  const cueSeconds = Array.from({ length: repeats }, (_, index) =>
    quizCueSeconds.map(at => Math.round((index * seconds + at) * 1000) / 1000)).flat();
  return { config: { ...quizConfig, durationInFrames: quizConfig.durationInFrames * repeats }, cueSeconds };
}
const cards = [
  ["水が固体になると、何と呼ぶ？", "氷"],
  ["日が沈む方角はどっち？", "西"],
  ["音を聞くために使う器官は？", "耳"],
] as const;

export function QuizVisual({ frame, illustrated = false, photo }: { frame: number; illustrated?: boolean; photo?: string }) {
  const sourceFrame = frame % quizConfig.durationInFrames;
  const card = Math.floor(sourceFrame / 210);
  const local = sourceFrame % 210;
  const reveal = local >= 180;
  const counting = local >= 30 && !reveal;
  const beat = Math.max(0, local - 30) % 30;
  const glow = Math.max(0, 1 - beat / 8);
  const label = reveal ? cards[card]![1] : counting ? String(5 - Math.floor((local - 30) / 30)) : "問題";
  const at = (left: number, top: number, width: number, height: number): CSSProperties =>
    ({ position: "absolute", left, top, width, height });
  return <div style={{ ...at(0, 0, 1280, 720), backgroundColor: "#dbe8ef", fontFamily: "IPAGothic", overflow: "hidden" }}>
    <div style={{ ...at(76, 84, 1128, 552), backgroundColor: "#183041", borderRadius: 30 }} />
    <div style={{ ...at(128, 124, 1024, 54), color: "#9fdacb", lineHeight: "54px", fontSize: 24 }}>練習クイズ　{card + 1} / 3</div>
    <div style={{ ...at(128, 207, 1024, 80), color: "#ffffff", lineHeight: "80px", fontSize: 42, textAlign: "center" }}>{cards[card]![0]}</div>
    <div style={{ ...at(570, 322, 140, 140), borderRadius: 70, backgroundColor: reveal ? "#68d9b8" : "#eedfa4",
      outline: counting ? `5px solid rgba(238,223,164,${(glow * 0.8).toFixed(3)})` : undefined }} />
    <div style={{ ...at(560, 322, 160, 140), lineHeight: "140px", color: "#183041", textAlign: "center", fontSize: counting ? 78 : 49 }}>{label}</div>
    {photo ? <img loading="lazy" src={photo} alt="" style={{ ...at(892, 310, 180, 160), objectFit: "contain" }} /> : null}
    {illustrated && !photo ? <svg viewBox="0 0 180 160" style={at(892, 310, 180, 160)}>
      <rect x={2} y={2} width={176} height={156} rx={20} fill="#203d50" />
      <g fill="none" stroke="#9fdacb" strokeWidth={4}>
        <circle cx={90} cy={80} r={55} />
        <path d="M35 80H145 M90 25V135" />
      </g>
      <path fill={["#ecd284", "#c3d9fa", "#69dac3"][card]}
        d={["M90 36L123 99L58 100Z", "M40 80L124 48L110 80L125 112Z", "M90 35Q133 39 126 82Q120 100 98 104L102 127Q61 130 53 89Q54 53 90 35Z"][card]} />
    </svg> : null}
    <div style={{ ...at(128, 539, 1024, 54), lineHeight: "54px", color: "#ecf5f3", fontSize: 25, textAlign: "center" }}>
      {reveal ? "答えを確認" : counting ? "目を閉じて考える" : "これから問題を出します"}
    </div>
  </div>;
}
