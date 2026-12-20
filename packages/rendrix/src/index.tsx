import { createContext, useContext, type ComponentType, type ReactNode, type CSSProperties, type HTMLAttributes, type ContextType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { edgeCropPath } from "./edge-crop";
import { AudioDeclarations, type AudioRequest } from "./media";
import { ArtifactDeclarations } from "./artifact";
export { Artifact, type ArtifactProps, type EmittedArtifact } from "./artifact";
import { LoopIterationProvider, LoopVolumeOffset } from "./loop-clock";
import { deriveSequenceClock, exactFrameNumber, frozenSequenceClock, readRetimedPosition, RetimedSequenceContext,
  shiftExactSequenceClock } from "./sequence-clock";

export type VideoConfig = { width: number; height: number; fps: number; durationInFrames: number };
export type Renderer = "auto" | "cpu" | "gpu" | "hybrid";
type FrameState = VideoConfig & { frame: number; clipDurationInFrames?: number; visualSample?: boolean; pixelDensity?: number };
const Context = createContext<FrameState | null>(null);
export function FrameProvider({ children, ...value }: FrameState & { children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
function useFrameContext() {
  const value = useContext(Context);
  if (!value) throw new Error("Video hooks must be used within a Rendrix frame");
  return value;
}
export function useCurrentFrame() { return useFrameContext().frame; }
type ScaleHookOptions = { dontThrowIfOutsideOfRemotion?: boolean };
/** Output pixels per logical composition pixel, not player or Studio zoom. */
export function usePixelDensity(options: ScaleHookOptions = {}) {
  const context = useContext(Context);
  if (!context && !options.dontThrowIfOutsideOfRemotion)
    throw new Error("usePixelDensity must be used within a Rendrix frame");
  return context?.pixelDensity ?? 1;
}

/** Native scene evaluation has no viewport fit or Studio zoom. */
export function useCurrentScale(options: ScaleHookOptions = {}) {
  const context = useContext(Context);
  if (!context && !options.dontThrowIfOutsideOfRemotion)
    throw new Error("useCurrentScale must be used within a Rendrix frame");
  return 1;
}
/** Internal visual resampling for trail layers, not a new output or audio clock. */
export function TrailVisualSample({ frame, children }: { frame: number; children: ReactNode }) {
  const context = useFrameContext();
  return <Context.Provider value={{ ...context, frame, visualSample: true }}>
    <RetimedSequenceContext.Provider value={null}>
      <ArtifactDeclarations.Provider value={null}>
        <AudioDeclarations.Provider value={null}>{children}</AudioDeclarations.Provider>
      </ArtifactDeclarations.Provider>
    </RetimedSequenceContext.Provider>
  </Context.Provider>;
}
export function useVideoConfig(): VideoConfig {
  const { width, height, fps, durationInFrames } = useFrameContext();
  return { width, height, fps, durationInFrames };
}
/** The scoped Remotion hook uses the local authored duration, not the output length. */
export function useRemotionVideoConfig(): VideoConfig {
  const { width, height, fps, durationInFrames, clipDurationInFrames } = useFrameContext();
  return { width, height, fps, durationInFrames: clipDurationInFrames ?? durationInFrames };
}
export { interpolate } from "./interpolation";

const fillStyle: CSSProperties = { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", display: "flex", flexDirection: "column" };
export function AbsoluteFill({ style, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} style={style ? { ...fillStyle, ...style } : fillStyle} />;
}
function validSequenceFrame(value: number, retimed: boolean) {
  return retimed
    ? Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    : Number.isSafeInteger(value);
}
export function Sequence({ from = 0, durationInFrames, trimBefore = 0, hidden = false, layout = "absolute-fill", width, height, className, style,
  cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0, freeze, loop = false, playbackRate = 1, children }: {
  from?: number; durationInFrames?: number; trimBefore?: number; hidden?: boolean; layout?: "absolute-fill" | "none";
  width?: number; height?: number; className?: string; style?: CSSProperties;
  cropLeft?: number; cropRight?: number; cropTop?: number; cropBottom?: number; freeze?: number | null; loop?: boolean; playbackRate?: number; children?: ReactNode;
}) {
  const context = useFrameContext();
  const parentRetimed = useContext(RetimedSequenceContext);
  const duration = durationInFrames ?? Infinity;
  if (!Number.isSafeInteger(from) || (duration !== Infinity && (!Number.isSafeInteger(duration) || duration <= 0))) throw new Error("Sequence requires integer from and positive integer duration");
  if (!Number.isSafeInteger(trimBefore) || trimBefore < 0) throw new Error("Sequence trimBefore requires a nonnegative integer");
  if ((width !== undefined && (!Number.isFinite(width) || width <= 0)) ||
      (height !== undefined && (!Number.isFinite(height) || height <= 0))) throw new Error("Sequence width and height must be positive finite numbers");
  const clipPath = edgeCropPath("Sequence", { cropLeft, cropRight, cropTop, cropBottom });
  if (clipPath && layout === "none") throw new Error('Sequence crop requires layout="absolute-fill"');
  if (clipPath && style?.clipPath && style.clipPath !== "none") throw new Error("Sequence crop cannot be combined with an inline clipPath");
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) throw new Error("Sequence playbackRate must be positive and finite");
  if (loop && duration === Infinity) throw new Error("Sequence loop requires a finite durationInFrames");
  if (hidden) return null;
  const retimed = parentRetimed !== null || playbackRate !== 1;
  const exact = retimed ? readRetimedPosition(parentRetimed, context.frame, from, playbackRate, duration, loop) : null;
  const relativeFrame = exact?.elapsedFrame ?? (context.frame - from) * playbackRate;
  if (exact ? exact.beforeStart || (!loop && exact.pastEnd) : relativeFrame < 0 || (!loop && relativeFrame >= duration)) return null;
  if (!validSequenceFrame(relativeFrame, retimed || context.visualSample === true)) throw new Error("Sequence elapsed frame exceeds the safe range");
  const cycleFrame = exact ? exactFrameNumber(exact.local) : loop ? relativeFrame % duration : relativeFrame;
  const exactLocal = exact ? shiftExactSequenceClock(exact.local, trimBefore) : null;
  const frame = exactLocal ? exactFrameNumber(exactLocal) : cycleFrame + trimBefore;
  if (!validSequenceFrame(frame, retimed || context.visualSample === true)) throw new Error("Sequence child frame exceeds the safe range");
  const body = freeze == null ? children : <Freeze frame={freeze}>{children}</Freeze>;
  const clock = exactLocal ? () => exactLocal : retimed
    ? deriveSequenceClock(parentRetimed, context.frame, from, playbackRate, duration, loop, trimBefore)
    : null;
  const child = <Context.Provider value={{
    ...context, frame, width: width ?? context.width, height: height ?? context.height,
    clipDurationInFrames: duration === Infinity ? context.durationInFrames : duration,
  }}>
    {clock === null ? body : <RetimedSequenceContext.Provider value={clock}>{body}</RetimedSequenceContext.Provider>}
  </Context.Provider>;
  const content = loop
    ? <LoopIterationProvider value={{ durationInFrames: duration, iteration: exact?.iteration ?? Math.floor(relativeFrame / duration) }}>
      <LoopVolumeOffset.Provider value={exact?.completedFrames ?? relativeFrame - cycleFrame}>{child}</LoopVolumeOffset.Provider>
    </LoopIterationProvider>
    : child;
  if (layout === "none") return content;
  const dimensions = width === undefined && height === undefined ? undefined : {
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
  const wrapperStyle = dimensions || clipPath ? { ...dimensions, ...style, ...(clipPath ? { clipPath } : {}) } : style;
  return <AbsoluteFill className={className} style={wrapperStyle}>{content}</AbsoluteFill>;
}

/** Hold a subtree on a local frame and mute its native audio without inserting a layout box. */
export function Freeze({ frame, active = true, children }: {
  frame: number; active?: boolean | ((currentFrame: number) => boolean); children?: ReactNode;
}) {
  const context = useFrameContext();
  const clock = useContext(RetimedSequenceContext);
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new Error("Freeze frame requires a nonnegative safe integer");
  }
  if (typeof active !== "boolean" && typeof active !== "function") {
    throw new Error("Freeze active requires a boolean or a frame predicate");
  }
  const enabled = typeof active === "function" ? active(context.frame) : active;
  if (typeof enabled !== "boolean") throw new Error("Freeze frame predicate must return a boolean");
  if (!enabled) return <>{children}</>;
  // Native audio is declared per output frame. Sampling one frozen source
  // slice over and over would produce repeated sound instead of a pause.
  return <Context.Provider value={{ ...context, frame }}>
    <AudioDeclarations.Provider value={null}>{clock === null ? children :
      <RetimedSequenceContext.Provider value={frozenSequenceClock(frame)}>{children}</RetimedSequenceContext.Provider>}
    </AudioDeclarations.Provider>
  </Context.Provider>;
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
  elastic: (bounciness = 1): Ease => t => {
    const envelope = Math.cos(t * Math.PI / 2) ** 3;
    return 1 - envelope * Math.cos(t * bounciness * Math.PI);
  },
  bounce: (t: number) => {
    if (t <= 0 || t >= 1) return Math.max(0, Math.min(1, t));
    const height = (offset: number) => ((11 * t - offset) / 4) ** 2;
    if (t < 4 / 11) return height(0);
    if (t < 8 / 11) return 0.75 + height(6);
    if (t < 10 / 11) return 0.9375 + height(9);
    return 0.984375 + height(10.5);
  },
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
export function validateConfig(config: VideoConfig, requireEvenDimensions = true) {
  for (const [key, value] of Object.entries(config)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer`);
  }
  if (config.width > 8192 || config.height > 8192 || config.fps > 240) throw new Error("Dimensions <= 8192 and fps <= 240 required");
  if (requireEvenDimensions && (config.width % 2 || config.height % 2)) throw new Error("H.264 requires even width and height");
}
type FrameMarkupOptions = { transparent?: boolean; opaqueBlack?: boolean; pixelDensity?: number;
  collectArtifact?: ContextType<typeof ArtifactDeclarations> };
export function frameHtml<P extends object = Record<string, never>>(Component: ComponentType<P>, config: VideoConfig, frame: number, props = {} as P, options: FrameMarkupOptions = {}) {
  return renderFrameMarkup(Component, config, frame, props, null, options);
}
export function frameData<P extends object = Record<string, never>>(Component: ComponentType<P>, config: VideoConfig, frame: number, props = {} as P, options: FrameMarkupOptions = {}) {
  const audio: AudioRequest[] = [];
  const html = renderFrameMarkup(Component, config, frame, props, audio, options);
  return { html, audio };
}
function renderFrameMarkup<P extends object>(Component: ComponentType<P>, config: VideoConfig, frame: number, props: P, audio: AudioRequest[] | null, { transparent = false, opaqueBlack = false, collectArtifact, pixelDensity = 1 }: FrameMarkupOptions) {
  const scene = <FrameProvider {...config} frame={frame} pixelDensity={pixelDensity}><Component {...props} /></FrameProvider>;
  const withAudio = audio ? <AudioDeclarations.Provider value={audio}>{scene}</AudioDeclarations.Provider> : scene;
  const markup = renderToStaticMarkup(collectArtifact ? <ArtifactDeclarations.Provider value={collectArtifact}>
    {withAudio}
  </ArtifactDeclarations.Provider> : withAudio);
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:${config.width}px;height:${config.height}px;overflow:hidden;background:${transparent ? "transparent" : opaqueBlack ? "#000" : "#fff"};font-family:Roboto}*{box-sizing:border-box}</style></head><body>${markup}</body></html>`;
}

export { Composition, Folder, type CompositionInfo, type InputProps, type CalculateMetadata } from "./compositions";

export type { RendrixPlugin, PluginContext, PluginFrame, PluginFramePatch } from "./plugins";
export { Series, Track, Loop, Transition, Captions, parseSrt, parseWebVtt, type Subtitle } from "./timeline";
export { AudioClip, VideoClip, type AudioClipProps, type VideoClipProps, type Rational } from "./media";

export { Furigana, type FuriganaProps } from "./furigana";
