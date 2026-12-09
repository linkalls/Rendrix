import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";

export type PlayerEvent = "play" | "pause" | "ended" | "frameupdate" | "seeked" | "mutechange" | "volumechange" | "ratechange";
type PlayerDetail = { frame: number; muted: boolean; volume: number; playbackRate: number };
type PlayerListener = (event: CustomEvent<PlayerDetail>) => void;

export interface PlayerRef {
  play(): Promise<void>;
  pause(): void;
  pauseAndReturnToPlayStart(): void;
  toggle(): Promise<void>;
  seekTo(frame: number): void;
  getCurrentFrame(): number;
  isPlaying(): boolean;
  mute(): void;
  unmute(): void;
  isMuted(): boolean;
  getVolume(): number;
  setVolume(volume: number): void;
  addEventListener(name: PlayerEvent, listener: PlayerListener): void;
  removeEventListener(name: PlayerEvent, listener: PlayerListener): void;
}

export type PlayerProps = {
  src: string;
  fps: number;
  durationInFrames: number;
  compositionWidth?: number;
  compositionHeight?: number;
  controls?: boolean;
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  /** Default mute state, read on mount. An explicit muted prop takes precedence. */
  initiallyMuted?: boolean;
  /** Initial volume, read on mount (0 to 1, not persisted). */
  initialVolume?: number;
  playbackRate?: number;
  /** Keep the pitch of the rendered MP4 when adjusting its playback rate. */
  preservePitch?: boolean;
  /** Rewind the non-looping preview when playback ends. Off by default. */
  moveToBeginningWhenEnded?: boolean;
  /** Zero-based starting frame, read on mount. Use seekTo() to move after mounting. */
  initialFrame?: number;
  style?: CSSProperties;
  ref?: Ref<PlayerRef>;
};

// Chromium can truncate a CFR timestamp such as 2/30 to microseconds
// *before* that picture starts. Seek just inside the requested frame.
const mediaTimeForFrame = (frame: number, fps: number) =>
  frame === 0 ? 0 : frame / fps + Math.min(1e-6, 0.25 / fps);

/** Browser adapter for an MP4 rendered by the native preview server. */
export function Player({
  src, fps, durationInFrames, compositionWidth, compositionHeight,
  controls = true, autoPlay, loop, muted, initiallyMuted = false, initialVolume, playbackRate = 1,
  preservePitch = true, moveToBeginningWhenEnded = false, initialFrame = 0, style, ref,
}: PlayerProps) {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(durationInFrames) || durationInFrames < 1)
    throw new Error("Preview Player requires a positive FPS and frame count");
  if (!Number.isFinite(playbackRate) || playbackRate < 0.25 || playbackRate > 2)
    throw new RangeError("Preview Player playbackRate must be between 0.25 and 2");

  const [startFrame] = useState(() => {
    if (!Number.isSafeInteger(initialFrame) || initialFrame < 0 || initialFrame >= durationInFrames)
      throw new RangeError("Preview Player initialFrame is outside the composition");
    return initialFrame;
  });
  const [initialAudio] = useState(() => {
    if (initialVolume !== undefined && (!Number.isFinite(initialVolume) || initialVolume < 0 || initialVolume > 1))
      throw new RangeError("Preview Player initialVolume must be between 0 and 1");
    return { muted: initiallyMuted, volume: initialVolume };
  });
  const video = useRef<HTMLVideoElement>(null);
  const initializedSource = useRef<string | undefined>(undefined);
  const playStart = useRef<{ frame: number } | null>(null);
  useLayoutEffect(() => {
    const element = video.current;
    if (!element || initializedSource.current === src) return;
    initializedSource.current = src;
    playStart.current = null;
    // Before metadata this sets the media element's default playback start position.
    // Do it before exposing the ref so an immediate seekTo() can override it.
    const frame = Math.min(startFrame, durationInFrames - 1);
    if (frame !== 0) element.currentTime = mediaTimeForFrame(frame, fps);
  }, [src, fps, durationInFrames, startFrame]);
  useLayoutEffect(() => {
    const element = video.current;
    if (!element) return;
    // Both values are needed: loading a new source restores the default rate.
    element.defaultPlaybackRate = playbackRate;
    element.playbackRate = playbackRate;
  }, [playbackRate, src]);
  useLayoutEffect(() => {
    const element = video.current;
    if (element && initialAudio.volume !== undefined) element.volume = initialAudio.volume;
  }, [initialAudio]);
  useLayoutEffect(() => {
    const element = video.current;
    if (element && "preservesPitch" in element) element.preservesPitch = preservePitch;
  }, [preservePitch, src]);
  const lastFrame = useRef<number>(-1);
  const lastRate = useRef(1);
  const lastMuted = useRef<boolean>(muted ?? initialAudio.muted);
  const [events] = useState(() => new EventTarget());
  const clampFrame = (frame: number) => Math.max(0, Math.min(durationInFrames - 1, frame));
  const frameAt = (element: HTMLVideoElement | null) =>
    clampFrame(Math.floor((element?.currentTime ?? 0) * fps + 1e-7));
  const notify = (name: PlayerEvent, element: HTMLVideoElement, frame = frameAt(element)) => {
    events.dispatchEvent(new CustomEvent<PlayerDetail>(name, {
      detail: { frame, muted: element.muted, volume: element.volume, playbackRate: element.playbackRate },
    }));
  };
  const updateFrame = (element: HTMLVideoElement, frame = frameAt(element)) => {
    if (frame === lastFrame.current) return;
    lastFrame.current = frame;
    notify("frameupdate", element, frame);
  };
  const hasPresentedFrameCallback = (element: HTMLVideoElement) =>
    typeof element.requestVideoFrameCallback === "function" &&
    typeof element.cancelVideoFrameCallback === "function";
  useLayoutEffect(() => {
    const element = video.current;
    if (!element || !hasPresentedFrameCallback(element)) return;
    let active = true;
    let pending: number;
    const onFrame: VideoFrameRequestCallback = (_, metadata) => {
      if (!active) return;
      // Use the presented frame timestamp, not the independently sampled playhead.
      if (!element.seeking && Number.isFinite(metadata.mediaTime)) {
        // A native snapshot is CFR; round its PTS to absorb browser timestamp quantization.
        updateFrame(element, clampFrame(Math.round(metadata.mediaTime * fps)));
      }
      if (active) pending = element.requestVideoFrameCallback(onFrame);
    };
    pending = element.requestVideoFrameCallback(onFrame);
    return () => {
      active = false;
      element.cancelVideoFrameCallback(pending);
    };
  }, [src, fps, durationInFrames, events]);

  const requestPlay = async (element: HTMLVideoElement) => {
    if (!element.paused && !element.ended) {
      await element.play();
      return;
    }
    // Capture before the asynchronous play event: the caller may seek immediately.
    const start = { frame: element.ended ? 0 : frameAt(element) };
    playStart.current = start;
    try {
      await element.play();
    } catch (error) {
      if (element.paused && playStart.current === start) playStart.current = null;
      throw error;
    }
  };

  useImperativeHandle(ref, () => ({
    play: async () => { if (video.current) await requestPlay(video.current); },
    pause: () => video.current?.pause(),
    pauseAndReturnToPlayStart() {
      const element = video.current;
      if (!element || element.paused || element.ended) return;
      const start = playStart.current?.frame ?? frameAt(element);
      element.pause();
      element.currentTime = mediaTimeForFrame(clampFrame(start), fps);
    },
    async toggle() {
      const element = video.current;
      if (element && (element.paused || element.ended)) await requestPlay(element);
      else element?.pause();
    },
    seekTo(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= durationInFrames)
        throw new RangeError("Player frame is outside the composition");
      if (video.current) video.current.currentTime = mediaTimeForFrame(frame, fps);
    },
    getCurrentFrame: () => frameAt(video.current),
    isPlaying: () => !!video.current && !video.current.paused && !video.current.ended,
    mute: () => { if (video.current) video.current.muted = true; },
    unmute: () => { if (video.current) video.current.muted = false; },
    isMuted: () => video.current?.muted ?? false,
    getVolume: () => video.current?.volume ?? 1,
    setVolume(volume) {
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new RangeError("Player volume must be between 0 and 1");
      if (video.current) video.current.volume = volume;
    },
    addEventListener: (name, listener) => events.addEventListener(name, listener as EventListener),
    removeEventListener: (name, listener) => events.removeEventListener(name, listener as EventListener),
  }), [durationInFrames, events, fps]);

  return <video ref={video} src={src} width={compositionWidth} height={compositionHeight} controls={controls}
    autoPlay={autoPlay} loop={loop} muted={muted ?? initialAudio.muted} style={style} playsInline preload="metadata"
    onLoadStart={() => { lastFrame.current = -1; }}
    onPlay={event => {
      const element = event.currentTarget;
      // Native controls and autoplay enter here without going through the ref.
      if (!element.paused && !element.ended) playStart.current ??= { frame: frameAt(element) };
      notify("play", element);
    }}
    onRateChange={event => {
      const element = event.currentTarget;
      if (element.playbackRate === lastRate.current) return;
      lastRate.current = element.playbackRate;
      notify("ratechange", element);
    }}
    onPause={event => {
      const element = event.currentTarget;
      if (element.paused || element.ended) playStart.current = null;
      notify("pause", element);
    }}
    onEnded={event => {
      const element = event.currentTarget;
      const last = frameAt(element);
      if (element.ended) {
        playStart.current = null;
        if (moveToBeginningWhenEnded && !element.loop) element.currentTime = 0;
      }
      // The event describes the frame that finished, even if already rewound.
      notify("ended", element, last);
    }}
    onTimeUpdate={event => {
      const element = event.currentTarget;
      if (!hasPresentedFrameCallback(element)) updateFrame(element);
    }}
    onSeeked={event => {
      updateFrame(event.currentTarget);
      notify("seeked", event.currentTarget);
    }}
    onVolumeChange={event => {
      const element = event.currentTarget;
      if (element.muted !== lastMuted.current) {
        lastMuted.current = element.muted;
        notify("mutechange", element);
      }
      notify("volumechange", element);
    }} />;
}
