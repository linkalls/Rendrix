export const config = { width: 64, height: 32, fps: 30, durationInFrames: 2 };

export default function ChromaStripes() {
  return <div style={{ display: "flex", width: "100%", height: "100%" }}>
    {Array.from({ length: 66 }, (_, x) => <div key={x}
      style={{ width: 1, flexShrink: 0, height: "100%", background: x % 2 === 0 ? "#ff0000" : "#0033ff" }} />)}
  </div>;
}
