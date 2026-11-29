import { useImperativeHandle, useRef, useState, type CSSProperties, type Ref } from "react";

export type PlayerEvent = "play" | "pause" | "ended" | "frameupdate" | "seeked" | "mutechange" | "volumechange";
type PlayerDetail = { frame: number; muted: boolean; volume: number };
type PlayerListener = (event: CustomEvent<PlayerDetail>) => void;

export interface PlayerRef {
  play(): Promise<void>;
  pause(): void;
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
  style?: CSSProperties;
  ref?: Ref<PlayerRef>;
};

/** Browser adapter for an MP4 rendered by the native preview server. */
export function Player({
  src, fps, durationInFrames, compositionWidth, compositionHeight,
  controls = true, autoPlay, loop, muted, style, ref,
}: PlayerProps) {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(durationInFrames) || durationInFrames < 1)
    throw new Error("Preview Player requires a positive FPS and frame count");

  const video = useRef<HTMLVideoElement>(null);
  const lastFrame = useRef<number>(-1);
  const lastMuted = useRef<boolean>(muted ?? false);
  const [events] = useState(() => new EventTarget());
  const frameAt = (element: HTMLVideoElement | null) =>
    Math.max(0, Math.min(durationInFrames - 1, Math.floor((element?.currentTime ?? 0) * fps + 1e-7)));
  const notify = (name: PlayerEvent, element: HTMLVideoElement) => {
    events.dispatchEvent(new CustomEvent<PlayerDetail>(name, {
      detail: { frame: frameAt(element), muted: element.muted, volume: element.volume },
    }));
  };
  const updateFrame = (element: HTMLVideoElement) => {
    const frame = frameAt(element);
    if (frame === lastFrame.current) return;
    lastFrame.current = frame;
    notify("frameupdate", element);
  };

  useImperativeHandle(ref, () => ({
    play: async () => { await video.current?.play(); },
    pause: () => video.current?.pause(),
    async toggle() {
      const element = video.current;
      if (element?.paused) await element.play();
      else element?.pause();
    },
    seekTo(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= durationInFrames)
        throw new RangeError("Player frame is outside the composition");
      if (video.current) video.current.currentTime = frame / fps;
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
    autoPlay={autoPlay} loop={loop} muted={muted} style={style} playsInline preload="metadata"
    onLoadStart={() => { lastFrame.current = -1; }}
    onPlay={event => notify("play", event.currentTarget)}
    onPause={event => notify("pause", event.currentTarget)}
    onEnded={event => notify("ended", event.currentTarget)}
    onTimeUpdate={event => updateFrame(event.currentTarget)}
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
