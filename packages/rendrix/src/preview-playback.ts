import type { PreviewOutcome } from "./preview-controller";

export type FrameClock = {
  /** Monotonic milliseconds, in the same domain as the animation callback. */
  now(): number;
  request(callback: (timeMs: number) => void): number;
  cancel(handle: number): void;
};

export interface PlaybackSource<T> {
  durationInFrames: number;
  request(frame: number): Promise<PreviewOutcome<T>>;
}

export type PlaybackSnapshot = Readonly<{
  mode: "paused" | "playing" | "ended" | "disposed";
  frame: number;
  error?: unknown;
}>;

// A slow source must still get a chance to finish. Clock ticks skip targets
// while a load is in flight, whereas an explicit seek may supersede that load.
export function createPreviewPlayback<T>(
  source: PlaybackSource<T>,
  fps: number,
  clock: FrameClock,
) {
  const last = source.durationInFrames - 1;
  if (!Number.isSafeInteger(last) || last < 0 || !Number.isFinite(fps) || fps <= 0) {
    throw new RangeError("Playback requires a positive frame rate and frame count");
  }

  let state: PlaybackSnapshot = Object.freeze({ mode: "paused", frame: 0 });
  let originTime = 0;
  let originFrame = 0;
  let playbackRate = 1;
  let loop = false;
  let ticket: number | undefined;
  let pending: { frame: number } | undefined;
  let delivered: number | undefined;
  const isPlaying = () => state.mode === "playing";
  const listeners = new Set<() => void>();

  const publish = (next: PlaybackSnapshot) => {
    if (next.mode === state.mode && next.frame === state.frame && next.error === state.error) return;
    state = Object.freeze(next);
    for (const notify of [...listeners]) {
      if (state !== next) break;
      if (!listeners.has(notify)) continue;
      try { notify(); } catch { /* One UI subscriber must not block playback. */ }
    }
  };
  const stopTick = () => {
    if (ticket !== undefined) clock.cancel(ticket);
    ticket = undefined;
  };
  const positionAt = (time: number) => originFrame + Math.max(0, time - originTime) * fps * playbackRate / 1000;
  const rawFrameAt = (time: number) => Math.floor(positionAt(time));
  const length = last + 1;
  const frameAt = (time: number) => loop ? rawFrameAt(time) % length : Math.min(last, rawFrameAt(time));
  const beyondLast = (time: number) => !loop && rawFrameAt(time) > last;

  const load = (frame: number) => {
    const task = { frame };
    pending = task;
    const complete = (outcome: PreviewOutcome<T>) => {
      if (pending !== task || state.mode === "disposed") return;
      pending = undefined;
      if (outcome.status === "ready") {
        delivered = frame;
        if (state.mode === "playing" && frame === last && state.frame === last && beyondLast(clock.now())) {
          stopTick();
          publish({ mode: "ended", frame });
        }
      } else if (outcome.status === "error" || outcome.status === "closed") {
        stopTick();
        publish({ mode: "paused", frame: state.frame,
          error: outcome.status === "error" ? outcome.error : new Error("Playback source is closed") });
      }
    };
    let result: Promise<PreviewOutcome<T>>;
    try { result = source.request(frame); } catch (error) { result = Promise.reject(error); }
    return result.then(outcome => {
      complete(outcome);
      return outcome;
    }, error => {
      const outcome = { status: "error" as const, frame, error };
      complete(outcome);
      return outcome;
    });
  };

  const schedule = () => {
    if (ticket !== undefined || state.mode !== "playing") return;
    ticket = clock.request(time => {
      ticket = undefined;
      if (state.mode !== "playing") return;
      const frame = frameAt(time);
      publish({ mode: "playing", frame });
      if (state.mode !== "playing" || state.frame !== frame) return;
      if (frame === last && !pending && delivered === last && beyondLast(time)) publish({ mode: "ended", frame });
      else if (!pending && delivered !== frame) void load(frame);
      schedule();
    });
  };

  return Object.freeze({
    getSnapshot: () => state,
    getPlaybackRate: () => playbackRate,
    getLoop: () => loop,
    setLoop(enabled: boolean) {
      if (state.mode === "disposed" || enabled === loop) return;
      if (isPlaying()) {
        const now = clock.now();
        const position = positionAt(now);
        // Rebase to the current pass when switching off. Switching on near
        // the end of a slow non-looping pass must not jump several loops.
        originFrame = loop ? position % length : Math.min(length, position);
        originTime = now;
      }
      loop = enabled;
    },
    setPlaybackRate(rate: number) {
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 2) {
        throw new RangeError("Preview playback rate must be between 0.25 and 2");
      }
      if (state.mode === "disposed" || rate === playbackRate) return;
      if (isPlaying()) {
        const now = clock.now();
        // Keep the fractional frame progress at this instant. Only future
        // wall-clock intervals use the new rate; do not supersede a load.
        originFrame = positionAt(now);
        originTime = now;
      }
      playbackRate = rate;
    },
    subscribe(listener: () => void) {
      if (state.mode === "disposed") return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    play() {
      if (state.mode === "disposed" || state.mode === "playing") return;
      originTime = clock.now();
      originFrame = state.mode === "ended" ? 0 : state.frame;
      publish({ mode: "playing", frame: originFrame });
      if (isPlaying() && !pending && delivered !== originFrame) void load(originFrame);
      schedule();
    },
    pause() {
      if (state.mode !== "playing") return;
      stopTick();
      publish({ mode: "paused", frame: state.frame });
    },
    seek(frame: number): Promise<PreviewOutcome<T>> {
      if (state.mode === "disposed") return Promise.resolve({ status: "closed" });
      if (!Number.isSafeInteger(frame) || frame < 0 || frame > last) {
        return Promise.reject(new RangeError("Playback frame is outside its composition"));
      }
      originTime = clock.now();
      originFrame = frame;
      const result = load(frame);
      publish({ mode: state.mode === "playing" ? "playing" : "paused", frame });
      schedule();
      return result;
    },
    dispose() {
      if (state.mode === "disposed") return;
      stopTick();
      pending = undefined;
      publish({ mode: "disposed", frame: state.frame });
      listeners.clear();
    },
  });
}
