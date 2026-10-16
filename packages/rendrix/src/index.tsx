import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

export type VideoConfig = { width: number; height: number; fps: number; durationInFrames: number };
export type Renderer = "auto" | "cpu" | "gpu" | "hybrid";
const Context = createContext<(VideoConfig & { frame: number }) | null>(null);
export function FrameProvider({ children, ...value }: VideoConfig & { frame: number; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
function useFrameContext() {
  const value = useContext(Context);
  if (!value) throw new Error("Video hooks must be used within a Rendrix frame");
  return value;
}
export function useCurrentFrame() { return useFrameContext().frame; }
export function useVideoConfig(): VideoConfig {
  const { width, height, fps, durationInFrames } = useFrameContext();
  return { width, height, fps, durationInFrames };
}
export function interpolate(frame: number, input: readonly [number, number], output: readonly [number, number]) {
  if (input[1] <= input[0]) throw new Error("Interpolation input must increase");
  const t = Math.max(0, Math.min(1, (frame - input[0]) / (input[1] - input[0])));
  return output[0] + (output[1] - output[0]) * t;
}
export function validateConfig(config: VideoConfig) {
  for (const [key, value] of Object.entries(config)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer`);
  }
  if (config.width > 8192 || config.height > 8192 || config.fps > 240) throw new Error("Dimensions <= 8192 and fps <= 240 required");
  if (config.width % 2 || config.height % 2) throw new Error("H.264 requires even width and height");
}
export function frameHtml(Component: ComponentType, config: VideoConfig, frame: number) {
  const markup = renderToStaticMarkup(<FrameProvider {...config} frame={frame}><Component /></FrameProvider>);
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}</style></head><body>${markup}</body></html>`;
}
