import { Easing as coreEasing, spring as nativeSpring } from "./index";

type NativeOptions = Parameters<typeof nativeSpring>[0];
type SpringConfig = NativeOptions["config"];

// The scoped Remotion adapter uses the critical response above this damping.
function scopedConfig(config: SpringConfig): SpringConfig {
  const { damping = 10, stiffness = 100, mass = 1 } = config ?? {};
  const critical = 2 * Math.sqrt(stiffness) * Math.sqrt(mass);
  return Number.isFinite(damping) && critical > 0 && damping > critical
    ? { ...config, damping: critical }
    : config;
}

// Keep per-frame calls bounded for unusually slow or sparsely sampled oscillations.
const MAX_REST_SCAN_FRAMES = 256;

// Durations are independent of frame, delay, playback direction and output range.
// Most compositions sample the same animation hundreds of times with fresh config objects.
const MAX_CACHED_REST_DURATIONS = 128;
const restDurations = new Map<string, number>();

function rememberDuration(key: string, frames: number) {
  if (restDurations.size >= MAX_CACHED_REST_DURATIONS) {
    restDurations.delete(restDurations.keys().next().value!);
  }
  restDurations.set(key, frames);
  return frames;
}

/** Measure the rest frame, falling back to a conservative envelope for long scans. */
export function measureSpring({ fps, config, threshold = 0.005 }: {
  fps: number; config?: SpringConfig; threshold?: number;
}): number {
  config = scopedConfig(config);
  const { damping = 10, stiffness = 100, mass = 1, overshootClamping = false } = config ?? {};
  if (![fps, damping, stiffness, mass, threshold].every(Number.isFinite) ||
      fps <= 0 || damping <= 0 || stiffness <= 0 || mass <= 0 || threshold <= 0 || threshold >= 1)
    throw new Error("Spring measurement requires positive damping, stiffness, mass, FPS and a threshold in (0, 1)");
  const key = `${fps},${damping},${stiffness},${mass},${threshold},${Boolean(overshootClamping)}`;
  const hit = restDurations.get(key);
  if (hit !== undefined) return hit;

  const omega = Math.sqrt(stiffness / mass);
  const alpha = damping / (2 * mass);
  const discriminant = omega * omega - alpha * alpha;
  if (!Number.isFinite(discriminant) || !Number.isFinite(alpha) || alpha <= 0 || omega <= 0)
    throw new Error("Spring parameters exceed numerical limits");

  let seconds: number;
  if (discriminant > 1e-10 * omega * omega) {
    // This envelope stays below the rest threshold after the returned time.
    seconds = (Math.log(Math.hypot(1, alpha / Math.sqrt(discriminant))) - Math.log(threshold)) / alpha;
  } else {
    let low = 0;
    let high = 1;
    const remaining = (t: number) => Math.abs(1 - nativeSpring({ frame: t, fps: 1, config }));
    while (remaining(high) > threshold) {
      high *= 2;
      if (!Number.isSafeInteger(Math.ceil(high * fps))) throw new Error("Spring duration exceeds the frame range");
    }
    for (let step = 0; step < 40; step++) {
      const mid = (low + high) / 2;
      if (remaining(mid) > threshold) low = mid;
      else high = mid;
    }
    seconds = high;
  }
  const frames = Math.max(1, Math.ceil(seconds * fps));
  if (!Number.isSafeInteger(frames)) throw new Error("Spring duration exceeds the frame range");
  if (discriminant > 1e-10 * omega * omega) {
    const oscillator = { ...config, overshootClamping: false };
    const stop = Math.max(0, frames - MAX_REST_SCAN_FRAMES);
    for (let frame = frames - 1; frame >= stop; frame--) {
      // The envelope proves all frames beyond the starting point have settled.
      if (Math.abs(1 - nativeSpring({ frame, fps, config: oscillator })) > threshold) {
        return rememberDuration(key, frame + 1);
      }
    }
  }
  return rememberDuration(key, frames);
}

export function spring({
  frame, fps, config, from = 0, to = 1, delay = 0, reverse = false,
  durationInFrames, durationRestThreshold,
}: NativeOptions & {
  from?: number; to?: number; delay?: number; reverse?: boolean;
  durationInFrames?: number; durationRestThreshold?: number;
}): number {
  if (![frame, fps, from, to, delay].every(Number.isFinite) || fps <= 0 || delay < 0 ||
      (durationInFrames !== undefined && (!Number.isSafeInteger(durationInFrames) || durationInFrames <= 0)))
    throw new Error("Invalid scoped spring parameters");
  const natural = durationInFrames !== undefined || reverse
    ? measureSpring({ fps, config, threshold: durationRestThreshold })
    : undefined;
  const elapsed = frame - delay;
  const local = reverse ? (durationInFrames ?? natural!) - elapsed : elapsed;
  if (durationInFrames !== undefined && local > durationInFrames) return to;
  const input = durationInFrames === undefined ? local : local * (natural! / durationInFrames);
  const value = nativeSpring({ frame: input, fps, config: scopedConfig(config) });
  return from + (to - from) * value;
}


type ScopedSpringEasingOptions = NonNullable<SpringConfig> & {
  allowTail?: boolean;
  durationRestThreshold?: number;
};

function springEasing({ allowTail = false, durationRestThreshold: threshold,
  ...config }: ScopedSpringEasingOptions = {}) {
  // The public easing clock is one normalized interval, independent of the scene FPS.
  const fps = 30;
  let restFrame: number | undefined;
  const curve = (fraction: number) => {
    if (fraction <= 0) return 0;
    if (fraction >= 1 && !allowTail) return 1;
    restFrame ??= measureSpring({ fps, config, threshold });
    return nativeSpring({ frame: restFrame * fraction, fps, config: scopedConfig(config) });
  };
  return Object.assign(curve, { remotionShouldExtendRight: allowTail });
}

function unitInterval(curve: (fraction: number) => number) {
  return (fraction: number) => fraction <= 0 ? 0 : fraction >= 1 ? 1 : curve(fraction);
}

/** Compatibility curves belong to the scoped import, leaving native callers unchanged. */
export const remotionEasing = {
  ...coreEasing,
  ease: unitInterval(coreEasing.ease),
  bezier: (...controls: Parameters<typeof coreEasing.bezier>) => unitInterval(coreEasing.bezier(...controls)),
  circle: (fraction: number) => coreEasing.circle(Math.max(0, Math.min(1, fraction))),
  exp: (fraction: number) => fraction === 0 ? 1 / 1024 : coreEasing.exp(fraction),
  spring: springEasing,
};
