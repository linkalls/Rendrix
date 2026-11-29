import { createContext, useContext, type ComponentType, type ReactNode, type CSSProperties, type HTMLAttributes } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AudioDeclarations, type AudioRequest } from "./media";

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
type Extrapolation = "extend" | "clamp" | "identity";
type InterpolationOptions = {
  easing?: (t: number) => number;
  extrapolateLeft?: Extrapolation;
  extrapolateRight?: Extrapolation;
  extrapolate?: Extrapolation;
};
export function interpolate(frame: number, input: readonly number[], output: readonly number[], options: InterpolationOptions = {}) {
  if (!Number.isFinite(frame) || input.length < 2 || input.length !== output.length ||
    input.some((x, i) => !Number.isFinite(x) || (i > 0 && x <= input[i - 1])) ||
    output.some(x => !Number.isFinite(x))) throw new Error("Interpolation requires finite, matching ranges and increasing input");
  const left = options.extrapolateLeft ?? options.extrapolate ?? "clamp";
  const right = options.extrapolateRight ?? options.extrapolate ?? "clamp";
  if (![left, right].every(mode => ["clamp", "extend", "identity"].includes(mode)))
    throw new Error("Invalid interpolation extrapolation mode");
  const last = input.length - 1;
  if (frame < input[0] && left !== "extend") return left === "identity" ? frame : output[0];
  if (frame > input[last] && right !== "extend") return right === "identity" ? frame : output[last];
  if (frame === input[0]) return output[0];
  if (frame === input[last]) return output[last];
  let index = 0;
  while (index < last - 1 && frame > input[index + 1]) index++;
  const t = (frame - input[index]) / (input[index + 1] - input[index]);
  return output[index] + (output[index + 1] - output[index]) * (options.easing?.(t) ?? t);
}

const fillStyle: CSSProperties = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", display: "flex", flexDirection: "column" };
export function AbsoluteFill({ style, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} style={style ? { ...fillStyle, ...style } : fillStyle} />;
}
export function Sequence({ from = 0, durationInFrames, trimBefore = 0, layout = "absolute-fill", children }: {
  from?: number; durationInFrames?: number; trimBefore?: number; layout?: "absolute-fill" | "none"; children?: ReactNode;
}) {
  const context = useFrameContext();
  const duration = durationInFrames ?? Infinity;
  if (!Number.isSafeInteger(from) || (durationInFrames !== undefined && (!Number.isSafeInteger(duration) || duration <= 0))) throw new Error("Sequence requires integer from and positive integer duration");
  if (!Number.isSafeInteger(trimBefore) || trimBefore < 0) throw new Error("Sequence trimBefore requires a nonnegative integer");
  const relativeFrame = context.frame - from;
  if (relativeFrame < 0 || relativeFrame >= duration) return null;
  const frame = relativeFrame + trimBefore;
  if (!Number.isSafeInteger(frame)) throw new Error("Sequence child frame exceeds the safe integer range");
  const content = <Context.Provider value={{ ...context, frame }}>{children}</Context.Provider>;
  return layout === "none" ? content : <AbsoluteFill>{content}</AbsoluteFill>;
}

/** Hold a visual subtree on a local frame without inserting a layout box. */
export function Freeze({ frame, active = true, children }: {
  frame: number; active?: boolean | ((currentFrame: number) => boolean); children?: ReactNode;
}) {
  const context = useFrameContext();
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new Error("Freeze frame requires a nonnegative safe integer");
  }
  if (typeof active !== "boolean" && typeof active !== "function") {
    throw new Error("Freeze active requires a boolean or a frame predicate");
  }
  const enabled = typeof active === "function" ? active(context.frame) : active;
  if (typeof enabled !== "boolean") throw new Error("Freeze frame predicate must return a boolean");
  return enabled ? <Context.Provider value={{ ...context, frame }}>{children}</Context.Provider> : <>{children}</>;
}

type Ease = (t: number) => number;
function cubicBezier(x1: number, y1: number, x2: number, y2: number): Ease {
  if (![x1, y1, x2, y2].every(Number.isFinite) || x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1)
    throw new Error("Bezier requires finite controls and x coordinates in 0..1");
  function coordinate(t: number, a: number, b: number) {
    return 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  }
  return x => {
    if (x <= 0 || x >= 1) return x;
    let lower = 0;
    let upper = 1;
    for (let iteration = 0; iteration < 30; iteration++) {
      const mid = (lower + upper) / 2;
      if (coordinate(mid, x1, x2) < x) lower = mid;
      else upper = mid;
    }
    return coordinate((lower + upper) / 2, y1, y2);
  };
}
export const Easing = {
  linear: (t: number) => t,
  ease: cubicBezier(0.42, 0, 1, 1),
  bezier: cubicBezier,
  step0: (t: number) => t > 0 ? 1 : 0,
  step1: (t: number) => t >= 1 ? 1 : 0,
  sin: (t: number) => 1 - Math.cos(t * Math.PI / 2),
  circle: (t: number) => 1 - Math.sqrt(1 - t * t),
  exp: (t: number) => t === 0 ? 0 : 2 ** (10 * (t - 1)),
  poly: (degree: number): Ease => t => t ** degree,
  back: (overshoot = 1.70158): Ease => t => t * t * ((overshoot + 1) * t - overshoot),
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
export function frameHtml<P extends object = Record<string, never>>(Component: ComponentType<P>, config: VideoConfig, frame: number, props = {} as P) {
  return renderFrameMarkup(Component, config, frame, props, null);
}
export function frameData<P extends object = Record<string, never>>(Component: ComponentType<P>, config: VideoConfig, frame: number, props = {} as P) {
  const audio: AudioRequest[] = [];
  const html = renderFrameMarkup(Component, config, frame, props, audio);
  return { html, audio };
}
function renderFrameMarkup<P extends object>(Component: ComponentType<P>, config: VideoConfig, frame: number, props: P, audio: AudioRequest[] | null) {
  const scene = <FrameProvider {...config} frame={frame}><Component {...props} /></FrameProvider>;
  const markup = renderToStaticMarkup(audio ? <AudioDeclarations.Provider value={audio}>{scene}</AudioDeclarations.Provider> : scene);
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden;background:#fff;font-family:Roboto}*{box-sizing:border-box}</style></head><body>${markup}</body></html>`;
}

export { Composition, Folder, type CompositionInfo, type InputProps, type CalculateMetadata } from "./compositions";

export type { RendrixPlugin, PluginContext, PluginFrame, PluginFramePatch } from "./plugins";
export { Series, Loop, Transition, Captions, parseSrt, parseWebVtt, type Subtitle } from "./timeline";
export { AudioClip, VideoClip, type AudioClipProps, type VideoClipProps, type Rational } from "./media";
