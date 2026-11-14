import { createContext, useContext, type ComponentType, type ReactNode, type CSSProperties, type HTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
export { VideoClip, AudioClip, type VideoClipProps, type AudioClipProps, type Rational, type AudioRequest } from "./media";
import type { AudioRequest } from "./media";
export { Series, Loop, Transition, Captions, parseSrt, type Subtitle } from "./timeline";
export { preparePlugins, type RendrixPlugin, type PluginContext, type PluginFrame, type PluginFramePatch, type PluginFrameContent } from "./plugins";

export type VideoConfig = { width: number; height: number; fps: number; durationInFrames: number };
export type Renderer = "auto" | "cpu" | "gpu" | "hybrid";
const Context = createContext<(VideoConfig & { frame: number; audio?: AudioRequest[] }) | null>(null);
export function FrameProvider({ children, ...value }: VideoConfig & { frame: number; audio?: AudioRequest[]; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
function useFrameContext() {
  const value = useContext(Context);
  if (!value) throw new Error("Video hooks must be used within a Rendrix frame");
  return value;
}
export function useCurrentFrame() { return useFrameContext().frame; }
/** Internal export-scoped SSR declaration collector; never global mutable state. */
export function useAudioDeclaration(request: AudioRequest | null) {
  const context = useFrameContext();
  if (!context.audio) throw new Error("AudioClip requires Rendrix frameData/render; HTML-only FrameProvider cannot export audio");
  if (request) {
    if (context.audio.length >= 64) throw new Error("At most 64 simultaneous audio tracks supported");
    context.audio.push(request);
  }
}
export function useVideoConfig(): VideoConfig {
  const { width, height, fps, durationInFrames } = useFrameContext();
  return { width, height, fps, durationInFrames };
}
export function interpolate(frame: number, input: readonly number[], output: readonly number[], options?: { easing?: (t: number) => number }) {
  if (!Number.isFinite(frame) || input.length < 2 || input.length !== output.length ||
    input.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= input[i - 1])) ||
    output.some(x => !Number.isFinite(x))) throw new Error("Interpolation requires finite, matching ranges and increasing input");
  if (frame <= input[0]) return output[0];
  if (frame >= input.at(-1)!) return output.at(-1)!;
  let index = 0;
  while (frame > input[index + 1]) index++;
  const t = (frame - input[index]) / (input[index + 1] - input[index]);
  return output[index] + (output[index + 1] - output[index]) * (options?.easing?.(t) ?? t);
}

const fillStyle: CSSProperties = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", display: "flex", flexDirection: "column" };
export function AbsoluteFill({ style, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} style={style ? { ...fillStyle, ...style } : fillStyle} />;
}
export function Sequence({ from = 0, durationInFrames, layout = "absolute-fill", children }: {
  from?: number; durationInFrames?: number; layout?: "absolute-fill" | "none"; children?: ReactNode;
}) {
  const context = useFrameContext();
  const duration = durationInFrames ?? Infinity;
  if (!Number.isSafeInteger(from) || (durationInFrames !== undefined && (!Number.isSafeInteger(duration) || duration <= 0))) throw new Error("Sequence requires integer from and positive integer duration");
  const frame = context.frame - from;
  if (frame < 0 || frame >= duration) return null;
  const content = <Context.Provider value={{ ...context, frame }}>{children}</Context.Provider>;
  return layout === "none" ? content : <AbsoluteFill>{content}</AbsoluteFill>;
}

type Ease = (t: number) => number;
export const Easing = {
  linear: (t: number) => t,
  quad: (t: number) => t * t,
  cubic: (t: number) => t * t * t,
  in: (ease: Ease): Ease => ease,
  out: (ease: Ease): Ease => t => 1 - ease(1 - t),
  inOut: (ease: Ease): Ease => t => t < 0.5 ? ease(t * 2) / 2 : 1 - ease((1 - t) * 2) / 2,
};

/** Analytic unit step response of a damped oscillator; deterministic at frame/fps. */
export function spring({ frame, fps, config = {} }: {
  frame: number; fps: number; config?: { damping?: number; stiffness?: number; mass?: number; overshootClamping?: boolean };
}) {
  const { damping = 10, stiffness = 100, mass = 1, overshootClamping = false } = config;
  if (![frame, fps, damping, stiffness, mass].every(Number.isFinite) || fps <= 0 || damping < 0 || stiffness <= 0 || mass <= 0) throw new Error("Invalid spring parameters");
  if (frame <= 0) return 0;
  const time = frame / fps;
  const omega = Math.sqrt(stiffness / mass);
  const alpha = damping / (2 * mass);
  const discriminant = omega * omega - alpha * alpha;
  if (!Number.isFinite(discriminant) || omega === 0) throw new Error("Spring parameters exceed numerical limits");
  let displacement: number;
  if (Math.abs(discriminant) <= 1e-10 * omega * omega) {
    displacement = Math.exp(-alpha * time) * (1 + alpha * time);
  } else if (discriminant > 0) {
    const frequency = Math.sqrt(discriminant);
    displacement = Math.exp(-alpha * time) * (Math.cos(frequency * time) + alpha / frequency * Math.sin(frequency * time));
  } else {
    const frequency = Math.sqrt(-discriminant);
    // Stable roots avoid cosh overflow in strongly overdamped systems.
    const slow = -omega * omega / (alpha + frequency);
    const fast = -alpha - frequency;
    displacement = (-fast * Math.exp(slow * time) + slow * Math.exp(fast * time)) / (slow - fast);
  }
  const value = 1 - displacement;
  return overshootClamping ? Math.max(0, Math.min(1, value)) : value;
}
export function validateConfig(config: VideoConfig) {
  for (const [key, value] of Object.entries(config)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer`);
  }
  if (config.width > 8192 || config.height > 8192 || config.fps > 240) throw new Error("Dimensions <= 8192 and fps <= 240 required");
  if (config.width % 2 || config.height % 2) throw new Error("H.264 requires even width and height");
}
export function frameHtml(Component: ComponentType, config: VideoConfig, frame: number) {
  return frameData(Component, config, frame).html;
}
export function frameData(Component: ComponentType<any>, config: VideoConfig, frame: number, inputProps: Record<string, unknown> = {}) {
  const audio: AudioRequest[] = [];
  const markup = renderToStaticMarkup(<FrameProvider {...config} frame={frame} audio={audio}><Component {...inputProps}/></FrameProvider>);
  if (/<(?:video|audio|canvas|iframe|script)\b/i.test(markup)) throw new Error("Browser media/canvas/iframe/script elements are unsupported; use VideoClip/AudioClip and native HTML/CSS");
  const styles = [...markup.matchAll(/\bstyle="([^"]*)"|<style[^>]*>([\s\S]*?)<\/style>/g)].map(match=>match[1]??match[2]);
  if (styles.some(style=>/(?:^|[;{\s])(?:backdrop-filter|filter|mix-blend-mode|perspective)\s*:\s*(?!none(?:[;}\s]|$))/i.test(style)))
    throw new Error("CSS filter, blend mode and perspective effects are unsupported in the verified native subset");
  return { html: `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}</style></head><body>${markup}</body></html>`, audio };
}
