/** A deterministic static layout used to verify the native reuse fast path. */
export const config = {
  width: 640,
  height: 360,
  fps: 30,
  durationInFrames: 120,
};

/** No frame hooks or external assets: every output frame is intentionally identical. */
export default function StaticScene() {
  return <div style={{
    width: 640, height: 360, padding: 28,
    background: "#14253b", color: "#ffffff",
    fontFamily: "Roboto", display: "flex", flexDirection: "column", gap: 18,
  }}>
    <h1 style={{ margin: 0, fontSize: 42 }}>Rendrix native scene cache</h1>
    <div style={{ padding: 16, borderRadius: 12, background: "#23415b", fontSize: 22 }}>
      Identical HTML should reuse layout, recorded scene and RGBA output.
    </div>
    <div style={{ display: "flex", gap: 12 }}>
      <div style={{ flex: 1, background: "#166390", height: 80 }} />
      <div style={{ flex: 1, background: "#d9a23f", height: 80 }} />
      <div style={{ flex: 1, background: "#55a78a", height: 80 }} />
    </div>
  </div>;
}
