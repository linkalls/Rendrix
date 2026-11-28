import { useCurrentFrame, type RendrixPlugin } from "rendrix";

/** Frame metadata stays in React; rendering remains in the native Rust engine. */
export const config = { width: 1280, height: 720, fps: 30, durationInFrames: 150 };

/**
 * Opt-in overlay. It runs as a Bun plugin around the frame transport, not
 * inside the native CPU/GPU rasterizer. No plugin-specific Rust dependency.
 */
export const plugins: RendrixPlugin[] = [{
  name: "example/watermark",
  transformFrame(frame) {
    const watermark = '<div style="position:absolute;right:32px;bottom:24px;' +
      'background:#14243b;color:white;padding:12px;font-size:20px">' +
      'Rendrix plugin overlay</div>';
    return { html: frame.html.replace("</body>", watermark + "</body>") };
  },
}];

export default function Composition() {
  const frame = useCurrentFrame();
  return <div style={{ width: 1280, height: 720, background: "#15273e",
    color: "white", fontSize: 54, padding: 96 }}>
    Native rendering, optional overlays
    <div style={{ fontSize: 30, marginTop: 48 }}>Frame {frame}</div>
  </div>;
}
