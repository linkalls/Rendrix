import { useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";

export type PlayerEvent = "play" | "pause" | "ended" | "frameupdate" | "timeupdate" | "seeked" | "mutechange" | "volumechange" | "ratechange" | "fullscreenchange" | "scalechange" | "error" | "waiting" | "resume" | "bufferingchange";
export type RenderVolumeSlider = (state: {
  volume: number;
  setVolume: (volume: number) => void;
  /** The always-visible MP4 overlay lays out its native range horizontally. */
  isVertical: false;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) => ReactNode;
type BufferingEvent = "waiting" | "resume" | "bufferingchange";
const DEFAULT_PLAYBACK_RATES = [0.5, 0.8, 1, 1.2, 1.5, 1.8, 2];

type PlayerDetail = { frame: number; muted: boolean; volume: number; playbackRate: number };
type PlayerListener<K extends PlayerEvent> = (event: CustomEvent<
  K extends "scalechange" ? { scale: number } :
  K extends "fullscreenchange" ? PlayerDetail & { isFullscreen: boolean } :
  K extends "error" ? PlayerDetail & { error: PreviewMediaError } :
  K extends "mutechange" ? PlayerDetail & { isMuted: boolean } :
  K extends BufferingEvent ? PlayerDetail & { isBuffering: boolean } : PlayerDetail
>) => void;

export class PreviewMediaError extends Error {
  constructor(readonly code: number) {
    const reasons: Record<number, string> = {
      1: "Loading the preview was interrupted.",
      2: "The preview could not be downloaded.",
      3: "The preview MP4 could not be decoded.",
      4: "The preview MP4 is unavailable or not supported by this browser.",
    };
    super(reasons[code] ?? "The preview MP4 could not be played.");
    this.name = "PreviewMediaError";
  }
}

export type ErrorFallback = (detail: { error: PreviewMediaError }) => ReactNode;
export type RenderLoading = (detail: { width: number; height: number }) => ReactNode;
export type RenderPoster = (detail: { width: number; height: number; isBuffering: boolean }) => ReactNode;
/** Non-interactive content inside the existing click-to-play button. */
export type RenderPlayPauseButton = (detail: { playing: boolean; isBuffering: boolean }) => ReactNode;

/** Non-interactive content inside the custom fullscreen button. */
export type RenderFullscreenButton = (detail: { isFullscreen: boolean }) => ReactNode;

export interface PlayerRef {
  play(): Promise<void>;
  pause(): void;
  pauseAndReturnToPlayStart(): void;
  toggle(): Promise<void>;
  seekTo(frame: number): void;
  getCurrentFrame(): number;
  /** The mounted layout wrapper, or the video itself in bare mode. */
  getContainerNode(): HTMLElement | null;
  /** Fitted composition size relative to the authored dimensions, in CSS pixels. */
  getScale(): number;
  isPlaying(): boolean;
  /** True while active playback is waiting for the MP4. */
  isBuffering(): boolean;
  mute(): void;
  unmute(): void;
  isMuted(): boolean;
  getVolume(): number;
  setVolume(volume: number): void;
  isFullscreen(): boolean;
  requestFullscreen(): Promise<void>;
  exitFullscreen(): Promise<void>;
  addEventListener<K extends PlayerEvent>(name: K, listener: PlayerListener<K>): void;
  removeEventListener<K extends PlayerEvent>(name: K, listener: PlayerListener<K>): void;
}

/** One WebVTT sidecar on the MP4's local playback clock. */
export type PreviewCaptionTrack = Readonly<{
  src: string;
  label?: string;
  language?: string;
  /** Ask the browser to show this track by default. A lone legacy captionTrack defaults to true. */
  default?: boolean;
}>;

export type PlayerProps = {
  src: string;
  fps: number;
  durationInFrames: number;
  compositionWidth?: number;
  compositionHeight?: number;
  controls?: boolean;
  /** Override unmodified Space on the focused video when native controls are enabled. */
  spaceKeyToPlayOrPause?: boolean;
  /** Enable exact frame navigation on the focused, paused video with native controls. */
  frameStepKeys?: boolean;
  /** Enable a focusable play target with paused frame shortcuts. Opt in on mount with controls={false}. */
  clickToPlay?: boolean;
  /** Replace the custom click-to-play button's visual content, not the native video bar. */
  renderPlayPauseButton?: RenderPlayPauseButton;
  /** Desktop double-click fullscreen for the custom click-to-play surface. Off by default. */
  doubleClickToFullscreen?: boolean;
  /** Same-origin WebVTT sidecar; this does not modify the MP4. */
  captionTrack?: PreviewCaptionTrack;
  /** Selectable WebVTT sidecars with at most one explicit default. Do not combine with captionTrack. */
  captionTracks?: readonly PreviewCaptionTrack[];
  /** Optional app-owned control layer. Supply on mount to keep it inside fullscreen. */
  renderCustomControls?: () => ReactNode;
  /** Hide the author overlay after mouse inactivity during playback. Omit or use 0 to disable. */
  autoHideCustomControlsAfterMs?: number;
  /** Enable the browser's fullscreen affordance and ref method. On by default. */
  allowFullscreen?: boolean;
  /** Opt in on mount with controls={false}; does not skin the native video bar. */
  renderFullscreenButton?: RenderFullscreenButton;
  autoPlay?: boolean;
  loop?: boolean;
  muted?: boolean;
  /** Default mute state, read on mount. An explicit muted prop takes precedence. */
  initiallyMuted?: boolean;
  /** Custom audio control overlay for controls={false}; the rendered node owns its actions. */
  renderMuteButton?: (state: { muted: boolean; volume: number }) => React.ReactNode;
  /** Author-owned MP4 volume slider. Opt in on mount with controls={false}. */
  renderVolumeSlider?: RenderVolumeSlider;
  /** Initial volume, read on mount (0 to 1, disables volume persistence). */
  initialVolume?: number;
  /** Optional localStorage key for volume alone, read on mount. */
  volumePersistenceKey?: string;
  playbackRate?: number;
  /** Opt-in selector mounted with controls={false}; rates must be within 0.25–2. */
  showPlaybackRateControl?: boolean | readonly number[];
  /** Keep the pitch of the rendered MP4 when adjusting its playback rate. */
  preservePitch?: boolean;
  /** Rewind the non-looping preview when playback ends. Off by default. */
  moveToBeginningWhenEnded?: boolean;
  /** Zero-based starting frame, read on mount. Use seekTo() to move after mounting. */
  initialFrame?: number;
  /** Optional inclusive playback bounds, relative to this MP4 snapshot. */
  inFrame?: number | null;
  outFrame?: number | null;
  /** Render a message for a browser failure to load or decode the native MP4. */
  errorFallback?: ErrorFallback;
  /** Visual overlay until the current MP4 has a decodable picture. Supply on mount. */
  renderLoading?: RenderLoading;
  /** Visual overlay. Supply on mount to enable poster layout without remounting the video. */
  renderPoster?: RenderPoster;
  /** Use rendered-player CSS pixels or authored composition pixels for the poster. */
  posterFillMode?: "player-size" | "composition-size";
  showPosterWhenUnplayed?: boolean;
  showPosterWhenPaused?: boolean;
  showPosterWhenEnded?: boolean;
  showPosterWhenBuffering?: boolean;
  /** Show the buffering poster while a paused seek is waiting for an MP4 frame. */
  showPosterWhenBufferingAndPaused?: boolean;
  /** Delay only the buffering poster (0 by default), not playback events or ref state. */
  bufferStateDelayInMilliseconds?: number;
  /** CSS class on the mounted player container (the video in bare mode). */
  className?: string;
  style?: CSSProperties;
  ref?: Ref<PlayerRef>;
};

// Chromium can truncate a CFR timestamp such as 2/30 to microseconds
// *before* that picture starts. Seek just inside the requested frame.
const mediaTimeForFrame = (frame: number, fps: number) =>
  frame === 0 ? 0 : frame / fps + Math.min(1e-6, 0.25 / fps);

function isPlayerFullscreen(element: HTMLVideoElement | null, wrapper: HTMLDivElement | null) {
  if (!element) return false;
  // For a player inside a shadow root, the document may report the host.
  const root = element.getRootNode() as Document | ShadowRoot;
  return root.fullscreenElement === element || (wrapper !== null && root.fullscreenElement === wrapper);
}

/** Browser adapter for an MP4 rendered by the native preview server. */
export function Player({
  src, fps, durationInFrames, compositionWidth, compositionHeight, captionTrack, captionTracks,
  controls = true, spaceKeyToPlayOrPause, frameStepKeys = false, clickToPlay = false, renderPlayPauseButton, doubleClickToFullscreen = false, allowFullscreen = true, renderFullscreenButton, autoPlay, loop, muted, initiallyMuted = false, renderMuteButton, renderVolumeSlider, initialVolume, volumePersistenceKey, playbackRate = 1, showPlaybackRateControl = false,
  preservePitch = true, moveToBeginningWhenEnded = false, initialFrame = 0, inFrame, outFrame, errorFallback,
  renderLoading, renderPoster, posterFillMode = "player-size", showPosterWhenUnplayed = false, showPosterWhenPaused = false, showPosterWhenEnded = false,
  showPosterWhenBuffering = false, showPosterWhenBufferingAndPaused = false, bufferStateDelayInMilliseconds = 0, renderCustomControls, autoHideCustomControlsAfterMs = 0, className, style, ref,
}: PlayerProps) {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(durationInFrames) || durationInFrames < 1)
    throw new Error("Preview Player requires a positive FPS and frame count");
  if (!Number.isFinite(playbackRate) || playbackRate < 0.25 || playbackRate > 2)
    throw new RangeError("Preview Player playbackRate must be between 0.25 and 2");
  const rateChoices = showPlaybackRateControl === true ? DEFAULT_PLAYBACK_RATES
    : showPlaybackRateControl === false ? null : showPlaybackRateControl;
  if (rateChoices && (!rateChoices.length || new Set(rateChoices).size !== rateChoices.length ||
    rateChoices.some(rate => !Number.isFinite(rate) || rate < 0.25 || rate > 2)))
    throw new RangeError("Preview Player showPlaybackRateControl requires unique rates between 0.25 and 2");
  if (!Number.isFinite(bufferStateDelayInMilliseconds) || bufferStateDelayInMilliseconds < 0 ||
    bufferStateDelayInMilliseconds > 2_147_483_647)
    throw new RangeError("Preview Player bufferStateDelayInMilliseconds must be between 0 and 2147483647");

  if (captionTrack && captionTracks) throw new Error("Preview Player accepts captionTrack or captionTracks, not both");
  const tracks = captionTracks ?? (captionTrack ? [captionTrack] : []);
  if (captionTracks) {
    if (new Set(captionTracks.map(track => track.src)).size !== captionTracks.length)
      throw new Error("Preview Player captionTracks require distinct source URLs");
    if (captionTracks.filter(track => track.default).length > 1)
      throw new Error("Preview Player captionTracks allow only one default");
  }

  const first = inFrame ?? 0;
  const last = outFrame ?? durationInFrames - 1;
  if (!Number.isSafeInteger(first) || first < 0 || first >= durationInFrames)
    throw new RangeError("Preview Player inFrame is outside the composition");
  if (!Number.isSafeInteger(last) || last >= durationInFrames ||
    (outFrame != null && last <= first) || last < first)
    throw new RangeError("Preview Player outFrame must be after inFrame and inside the composition");
  const restricted = first !== 0 || last !== durationInFrames - 1;
  const clampRange = (frame: number) => Math.max(first, Math.min(last, frame));

  const [startFrame] = useState(() => {
    if (!Number.isSafeInteger(initialFrame) || initialFrame < 0 || initialFrame >= durationInFrames)
      throw new RangeError("Preview Player initialFrame is outside the composition");
    return initialFrame;
  });
  const [initialAudio] = useState(() => {
    if (initialVolume !== undefined && (!Number.isFinite(initialVolume) || initialVolume < 0 || initialVolume > 1))
      throw new RangeError("Preview Player initialVolume must be between 0 and 1");
    return { muted: initiallyMuted, volume: initialVolume, volumeKey: initialVolume === undefined ? volumePersistenceKey : undefined };
  });
  const video = useRef<HTMLVideoElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [posterLayout] = useState(() => typeof renderPoster === "function");
  const [loadingLayout] = useState(() => typeof renderLoading === "function");
  const hasLoadingVisual = loadingLayout && typeof renderLoading === "function";
  const [readySource, setReadySource] = useState<string | null>(null);
  const markInitialPicture = (element: HTMLVideoElement) => {
    if (loadingLayout && !element.seeking && !element.error &&
      element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) setReadySource(src);
  };
  // Keep the same video node if the author hides the target later. Adding
  // a wrapping box to an already-mounted player would reload playback.
  const [clickLayout] = useState(() => clickToPlay && !controls);
  const [customControlsLayout] = useState(() => typeof renderCustomControls === "function");
  const [fullscreenButtonLayout] = useState(() => !controls && typeof renderFullscreenButton === "function");
  const [rateLayout] = useState(() => !controls && rateChoices !== null);
  const [displayedRate, setDisplayedRate] = useState(playbackRate);
  const [muteLayout] = useState(() => !controls && typeof renderMuteButton === "function");
  const [volumeSliderLayout] = useState(() => !controls && typeof renderVolumeSlider === "function");
  const volumeSliderInput = useRef<HTMLInputElement>(null);
  const [muteButtonState, setMuteButtonState] = useState(() => ({
    muted: muted ?? initialAudio.muted, volume: initialAudio.volume ?? 1,
  }));
  const syncMuteButton = (element: HTMLVideoElement) => {
    if (muteLayout || volumeSliderLayout) setMuteButtonState(previous =>
      previous.muted === element.muted && previous.volume === element.volume
        ? previous : { muted: element.muted, volume: element.volume });
  };
  const assignVolume = (volume: number) => {
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new RangeError("Player volume must be between 0 and 1");
    const element = video.current;
    if (element) {
      element.volume = volume;
      syncMuteButton(element);
    }
  };
  const layeredLayout = posterLayout || loadingLayout || clickLayout || customControlsLayout ||
    fullscreenButtonLayout || rateLayout || muteLayout || volumeSliderLayout;
  const showClickTarget = clickLayout && clickToPlay && !controls;
  const hasCustomPlayButton = showClickTarget && typeof renderPlayPauseButton === "function";
  const pendingClick = useRef<number | null>(null);
  const cancelPendingClick = () => {
    if (pendingClick.current === null) return;
    window.clearTimeout(pendingClick.current);
    pendingClick.current = null;
  };
  useLayoutEffect(() => cancelPendingClick,
    [allowFullscreen, clickToPlay, controls, doubleClickToFullscreen, first, last, fps, src]);
  const [posterSize, setPosterSize] = useState<{ width: number; height: number; sourceWidth: number; sourceHeight: number } | null>(null);
  const [playedSource, setPlayedSource] = useState<string | null>(null);
  const [posterWait, setPosterWait] = useState<{ src: string; since: number } | null>(null);
  const [pausedSeekWait, setPausedSeekWait] = useState<{ src: string; since: number } | null>(null);
  const pendingVisualWait = (showPosterWhenBufferingAndPaused ? pausedSeekWait : null) ??
    (showPosterWhenBuffering || hasCustomPlayButton ? posterWait : null);
  const [revealedWait, setRevealedWait] = useState<typeof posterWait>(null);
  useLayoutEffect(() => {
    if (!pendingVisualWait || pendingVisualWait.src !== src ||
      bufferStateDelayInMilliseconds === 0 || revealedWait === pendingVisualWait) return;
    const remaining = bufferStateDelayInMilliseconds - (performance.now() - pendingVisualWait.since);
    if (remaining <= 0) {
      setRevealedWait(pendingVisualWait);
      return;
    }
    const timer = setTimeout(() => setRevealedWait(pendingVisualWait), Math.ceil(remaining));
    return () => clearTimeout(timer);
  }, [src, pendingVisualWait, revealedWait, bufferStateDelayInMilliseconds]);
  const [posterPlayback, setPosterPlayback] = useState({ paused: true, ended: false, seeking: false });
  // A bounded range finishes without the browser's native ended flag.
  const rangeEndFrame = useRef<number | null>(null);
  const lastVolume = useRef<number>(1);
  const buffering = useRef(false);
  const initializedSource = useRef<string | undefined>(undefined);
  const playStart = useRef<{ frame: number } | null>(null);
  const failedSource = useRef<{ src: string; error: PreviewMediaError } | null>(null);
  const [failure, setFailure] = useState<{ src: string; error: PreviewMediaError } | null>(null);
  const mediaError = failure?.src === src ? failure.error : null;
  useLayoutEffect(() => {
    const element = video.current;
    if (!element) return;
    // Both values are needed: loading a new source restores the default rate.
    element.defaultPlaybackRate = playbackRate;
    element.playbackRate = playbackRate;
    if (rateLayout) setDisplayedRate(element.playbackRate);
  }, [playbackRate, src, rateLayout]);
  useLayoutEffect(() => {
    const element = video.current;
    if (!element) return;
    let volume = initialAudio.volume;
    if (initialAudio.volumeKey) {
      try {
        const value = element.ownerDocument.defaultView?.localStorage.getItem(initialAudio.volumeKey);
        const saved: unknown = value == null ? null : JSON.parse(value);
        if (typeof saved === "number" && Number.isFinite(saved) && saved >= 0 && saved <= 1)
          volume = saved;
      } catch {
        // Storage can be denied (for example, in an opaque-origin embed).
      }
    }
    if (volume !== undefined) element.volume = volume;
    lastVolume.current = element.volume;
  }, [initialAudio]);
  useLayoutEffect(() => {
    const element = video.current;
    if (element) syncMuteButton(element);
  }, [muteLayout, volumeSliderLayout, muted, src]);
  useLayoutEffect(() => {
    const element = video.current;
    if (element && "preservesPitch" in element) element.preservesPitch = preservePitch;
  }, [preservePitch, src]);
  const lastFrame = useRef<number>(-1);
  const lastTimeUpdate = useRef<{ frame: number; at: number } | null>(null);
  const lastRate = useRef(1);
  const lastMuted = useRef<boolean>(muted ?? initialAudio.muted);
  const [events] = useState(() => new EventTarget());
  // Geometry changes are independent of the MP4 clock. Keep the last fitted
  // scale on the ref rather than notifying React on every resize/layout pass.
  const scale = useRef(1);
  useLayoutEffect(() => {
    const element = video.current;
    const view = element?.ownerDocument.defaultView;
    if (!element || !view) return;
    const px = (s: string) => Number.parseFloat(s) || 0;
    const measure = (content?: DOMRectReadOnly) => {
      const sourceWidth = compositionWidth ?? element.videoWidth;
      const sourceHeight = compositionHeight ?? element.videoHeight;
      if (posterLayout || loadingLayout) {
        const { clientWidth: width, clientHeight: height } = element;
        if (width > 0 && height > 0) setPosterSize(previous =>
          previous?.width === width && previous.height === height &&
          previous.sourceWidth === sourceWidth && previous.sourceHeight === sourceHeight
            ? previous : { width, height, sourceWidth, sourceHeight });
      }
      if (!(sourceWidth > 0 && sourceHeight > 0)) return;
      // ResizeObserver reports the CSS content box without layout transforms.
      // Measure it synchronously on mount and when the intrinsic size changes.
      let width: number, height: number;
      if (content) {
        ({ width, height } = content);
      } else {
        if (!element.getClientRects().length) return;
        const css = view.getComputedStyle(element);
        width = px(css.width); height = px(css.height);
        if (css.boxSizing === "border-box") {
          width -= px(css.paddingLeft) + px(css.paddingRight) + px(css.borderLeftWidth) + px(css.borderRightWidth);
          height -= px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth);
        }
      }
      const next = Math.min(width / sourceWidth, height / sourceHeight);
      if (!Number.isFinite(next) || next <= 0 || next === scale.current) return;
      scale.current = next;
      events.dispatchEvent(new CustomEvent("scalechange", { detail: { scale: next } }));
    };
    const remeasure = () => measure();
    const Observer = view.ResizeObserver;
    const observer = Observer ? new Observer(([entry]) => {
      if (entry) measure(entry.contentRect);
    }) : null;
    observer?.observe(element);
    if (!observer) view.addEventListener("resize", remeasure);
    element.addEventListener("loadedmetadata", remeasure);
    element.addEventListener("resize", remeasure);
    remeasure();
    return () => {
      observer?.disconnect();
      if (!observer) view.removeEventListener("resize", remeasure);
      element.removeEventListener("loadedmetadata", remeasure);
      element.removeEventListener("resize", remeasure);
    };
  }, [compositionWidth, compositionHeight, events, posterLayout, loadingLayout]);
  const clampFrame = (frame: number) => Math.max(0, Math.min(durationInFrames - 1, frame));
  const rawFrame = (element: HTMLVideoElement | null) =>
    clampFrame(Math.floor((element?.currentTime ?? 0) * fps + 1e-7));
  const frameAt = (element: HTMLVideoElement | null) => clampRange(rawFrame(element));
  const seekWithinRange = (element: HTMLVideoElement) => {
    if (!restricted) return;
    const frame = rawFrame(element);
    const target = clampRange(frame);
    if (target !== frame) element.currentTime = mediaTimeForFrame(target, fps);
  };
  const syncPosterPlayback = (element: HTMLVideoElement) => {
    if (!layeredLayout) return;
    if (!element.paused || (rangeEndFrame.current !== null && rawFrame(element) !== rangeEndFrame.current))
      rangeEndFrame.current = null;
    const paused = element.paused;
    const ended = element.ended || rangeEndFrame.current !== null;
    const seeking = element.seeking;
    if (posterLayout) {
      // A paused scrub is a visual state only, not a stalled play request.
      const needsFrame = paused && !ended && seeking && !element.error &&
        element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA;
      setPausedSeekWait(previous => needsFrame
        ? previous?.src === src ? previous : { src, since: performance.now() }
        : null);
    }
    setPosterPlayback(previous => previous.paused === paused && previous.ended === ended && previous.seeking === seeking
      ? previous : { paused, ended, seeking });
  };
  const eventDetail = (element: HTMLVideoElement, frame = frameAt(element)): PlayerDetail => ({
    frame, muted: element.muted, volume: element.volume, playbackRate: element.playbackRate,
  });
  const notify = (name: Exclude<PlayerEvent, "fullscreenchange" | "scalechange" | "error" | "mutechange" | BufferingEvent>, element: HTMLVideoElement, frame = frameAt(element)) => {
    events.dispatchEvent(new CustomEvent<PlayerDetail>(name, {
      detail: eventDetail(element, frame),
    }));
  };
  const setBuffering = (element: HTMLVideoElement, next: boolean, resumed = false) => {
    if (buffering.current === next) return;
    buffering.current = next;
    if (posterLayout || clickLayout) setPosterWait(next ? { src, since: performance.now() } : null);
    const detail = { ...eventDetail(element), isBuffering: next };
    if (next || resumed) events.dispatchEvent(new CustomEvent(next ? "waiting" : "resume", { detail }));
    events.dispatchEvent(new CustomEvent("bufferingchange", { detail }));
  };
  const wantsPlayback = (element: HTMLVideoElement | null) =>
    !!element && !element.error && !element.paused && !element.ended;
  useLayoutEffect(() => {
    const element = video.current;
    if (!element) return;
    if (initializedSource.current === src) {
      seekWithinRange(element);
      return;
    }
    initializedSource.current = src;
    if (loadingLayout) setReadySource(null);
    setBuffering(element, false);
    rangeEndFrame.current = null;
    if (posterLayout) {
      setPlayedSource(null);
      setPausedSeekWait(null);
    }
    if (layeredLayout) setPosterPlayback({ paused: true, ended: false, seeking: false });
    playStart.current = null;
    if (failedSource.current && failedSource.current.src !== src) {
      failedSource.current = null;
      setFailure(null);
    }
    // Before metadata this sets the media element's default playback start position.
    // Do it before exposing the ref so an immediate seekTo() can override it.
    const frame = clampRange(startFrame);
    if (frame !== 0) element.currentTime = mediaTimeForFrame(frame, fps);
  }, [src, fps, durationInFrames, startFrame, first, last, loadingLayout]);
  const fullscreenState = useRef(false);
  const [fullscreenButtonState, setFullscreenButtonState] = useState({ available: false, active: false });
  const [fullscreenAspect, setFullscreenAspect] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = video.current;
    if (!element) return;
    const document = element.ownerDocument;
    const syncLayeredFullscreen = () => {
      const wrapper = container.current;
      if (!wrapper || document.fullscreenElement !== wrapper) {
        setFullscreenAspect(null);
        return;
      }
      const aspect = (element.videoWidth || compositionWidth || 16) / (element.videoHeight || compositionHeight || 9);
      setFullscreenAspect(Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9);
    };
    const syncFullscreenButton = (active: boolean) => {
      if (!fullscreenButtonLayout) return;
      const wrapper = container.current;
      const available = !!wrapper?.requestFullscreen && !!document.exitFullscreen && document.fullscreenEnabled;
      setFullscreenButtonState(previous => previous.available === available && previous.active === active
        ? previous : { available, active });
    };
    fullscreenState.current = isPlayerFullscreen(element, container.current);
    syncLayeredFullscreen();
    syncFullscreenButton(fullscreenState.current);
    const onFullscreenChange = () => {
      syncLayeredFullscreen();
      const isFullscreen = isPlayerFullscreen(element, container.current);
      syncFullscreenButton(isFullscreen);
      if (fullscreenState.current === isFullscreen) return;
      fullscreenState.current = isFullscreen;
      events.dispatchEvent(new CustomEvent("fullscreenchange", {
        detail: { ...eventDetail(element), isFullscreen },
      }));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    element.addEventListener("loadedmetadata", syncLayeredFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      element.removeEventListener("loadedmetadata", syncLayeredFullscreen);
    };
  }, [compositionHeight, compositionWidth, durationInFrames, events, fps, fullscreenButtonLayout]);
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
    if (!element || mediaError || !hasPresentedFrameCallback(element)) return;
    let active = true;
    let pending: number;
    const onFrame: VideoFrameRequestCallback = (_, metadata) => {
      if (!active) return;
      // Use the presented frame timestamp, not the independently sampled playhead.
      if (!element.seeking && Number.isFinite(metadata.mediaTime)) {
        // A native snapshot is CFR; round its PTS to absorb browser timestamp quantization.
        const presented = clampFrame(Math.round(metadata.mediaTime * fps));
        if (presented >= first && presented <= last) updateFrame(element, presented);
      }
      if (active) pending = element.requestVideoFrameCallback(onFrame);
    };
    pending = element.requestVideoFrameCallback(onFrame);
    return () => {
      active = false;
      element.cancelVideoFrameCallback(pending);
    };
  }, [src, fps, durationInFrames, first, last, events, mediaError]);

  const finishRange = (element: HTMLVideoElement, frame = last) => {
    if (loop) {
      element.currentTime = mediaTimeForFrame(first, fps);
      if (element.paused) void element.play().catch(() => {});
      return;
    }
    element.pause();
    setBuffering(element, false);
    playStart.current = null;
    if (posterLayout && !moveToBeginningWhenEnded) rangeEndFrame.current = frame;
    element.currentTime = mediaTimeForFrame(moveToBeginningWhenEnded ? first : frame, fps);
    syncPosterPlayback(element);
    notify("ended", element, frame);
  };

  useLayoutEffect(() => {
    const element = video.current;
    if (!element || !restricted || mediaError) return;
    // Native timeupdate can be spaced hundreds of milliseconds apart. Recheck
    // the media clock at the boundary, without a render per polling tick.
    const endTime = (last + 1) / fps;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => { if (pending !== undefined) clearTimeout(pending); pending = undefined; };
    const schedule = () => {
      cancel();
      if (!wantsPlayback(element) || element.seeking || element.readyState < 2) return;
      if (element.currentTime + 0.0005 >= endTime) {
        finishRange(element);
        return;
      }
      const millisecondsLeft = 1000 * (endTime - element.currentTime) / element.playbackRate;
      pending = setTimeout(schedule, Math.min(1000, Math.max(4, millisecondsLeft)));
    };
    const run = ["playing", "seeked", "ratechange", "timeupdate"] as const;
    const stop = ["pause", "seeking", "waiting", "ended", "emptied", "error"] as const;
    for (const name of run) element.addEventListener(name, schedule);
    for (const name of stop) element.addEventListener(name, cancel);
    schedule();
    return () => {
      cancel();
      for (const name of run) element.removeEventListener(name, schedule);
      for (const name of stop) element.removeEventListener(name, cancel);
    };
  }, [src, first, last, restricted, fps, loop, moveToBeginningWhenEnded, mediaError, events]);

  const preparePlay = (element: HTMLVideoElement) => {
    if (!restricted) return;
    const frame = rawFrame(element);
    if (element.ended || frame < first || frame >= last)
      element.currentTime = mediaTimeForFrame(first, fps);
  };
  const requestPlay = async (element: HTMLVideoElement) => {
    // Read the currently mounted source, including from a previously held ref.
    if (failedSource.current) throw failedSource.current.error;
    if (!element.paused && !element.ended) {
      await element.play();
      return;
    }
    // Capture before the asynchronous play event: the caller may seek immediately.
    preparePlay(element);
    const start = { frame: element.ended ? first : frameAt(element) };
    playStart.current = start;
    try {
      await element.play();
    } catch (error) {
      if (element.paused && playStart.current === start) playStart.current = null;
      throw error;
    }
  };
  const togglePlayback = async () => {
    const element = video.current;
    if (element && (element.paused || element.ended)) await requestPlay(element);
    else element?.pause();
  };

  const stepWithKey = (element: HTMLVideoElement, key: string) => {
    if (!element.paused || element.error || element.readyState < HTMLMediaElement.HAVE_METADATA ||
        (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End")) return false;
    const current = frameAt(element);
    const target = key === "Home" ? first : key === "End" ? last
      : clampRange(current + (key === "ArrowRight" ? 1 : -1));
    if (target !== current) {
      element.currentTime = mediaTimeForFrame(target, fps);
      syncPosterPlayback(element);
    }
    return true;
  };

  useImperativeHandle(ref, () => ({
    play: async () => { if (video.current) await requestPlay(video.current); },
    pause: () => video.current?.pause(),
    pauseAndReturnToPlayStart() {
      const element = video.current;
      if (!element || element.paused || element.ended) return;
      const start = playStart.current?.frame ?? frameAt(element);
      element.pause();
      element.currentTime = mediaTimeForFrame(clampRange(start), fps);
    },
    toggle: togglePlayback,
    seekTo(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= durationInFrames)
        throw new RangeError("Player frame is outside the composition");
      const element = video.current;
      if (!element) return;
      element.currentTime = mediaTimeForFrame(clampRange(frame), fps);
      syncPosterPlayback(element);
    },
    getScale: () => scale.current,
    getCurrentFrame: () => frameAt(video.current),
    getContainerNode: () => container.current ?? video.current,
    isPlaying: () => wantsPlayback(video.current),
    isBuffering: () => buffering.current && wantsPlayback(video.current),
    mute: () => { if (video.current) video.current.muted = true; },
    unmute: () => { if (video.current) video.current.muted = false; },
    isMuted: () => video.current?.muted ?? false,
    getVolume: () => video.current?.volume ?? 1,
    setVolume: assignVolume,
    isFullscreen: () => isPlayerFullscreen(video.current, container.current),
    async requestFullscreen() {
      if (!allowFullscreen) throw new Error("Preview Player fullscreen is disabled");
      const element = video.current;
      const wrapper = container.current;
      const target = wrapper ?? element;
      if (!element || !target?.requestFullscreen || !target.ownerDocument.fullscreenEnabled)
        throw new Error("Preview Player fullscreen is unavailable in this browser or document");
      // Match the double-click route: keep layered controls and posters over the video.
      if (!isPlayerFullscreen(element, wrapper)) await target.requestFullscreen();
    },
    async exitFullscreen() {
      const element = video.current;
      // Never exit fullscreen belonging to another player or the host page.
      if (element && isPlayerFullscreen(element, container.current)) await element.ownerDocument.exitFullscreen();
    },
    addEventListener: (name, listener) => events.addEventListener(name, listener as EventListener),
    removeEventListener: (name, listener) => events.removeEventListener(name, listener as EventListener),
  }), [allowFullscreen, durationInFrames, events, fps, first, last]);

  // Use one centered, aspect-preserving box for picture and layers. The
  // fullscreen container itself may not have the same ratio as the snapshot.
  const fullscreenBox = fullscreenAspect === null ? undefined : {
    width: `min(100vw, ${100 * fullscreenAspect}vh)`,
    height: `min(100vh, ${100 / fullscreenAspect}vw)`,
    margin: "auto",
  };
  const picture = <video ref={video} className={layeredLayout ? undefined : className} src={src} width={compositionWidth} height={compositionHeight} controls={controls}
    controlsList={allowFullscreen ? undefined : "nofullscreen"}
    autoPlay={autoPlay} loop={loop && !restricted} muted={muted ?? initialAudio.muted}
    style={mediaError ? { ...style, display: "none" } : layeredLayout ? { verticalAlign: "top", ...style, ...(fullscreenBox && {
      ...fullscreenBox, position: "absolute", inset: 0, maxWidth: "none", maxHeight: "none",
      minWidth: 0, minHeight: 0, objectFit: "contain", boxSizing: "border-box",
    }) } : style}
    playsInline preload={hasLoadingVisual ? "auto" : "metadata"}
    aria-keyshortcuts={controls ? [
      spaceKeyToPlayOrPause === true ? "Space" : "",
      frameStepKeys ? "ArrowLeft ArrowRight Home End" : "",
    ].filter(Boolean).join(" ") || undefined : undefined}
    onKeyDown={controls && (spaceKeyToPlayOrPause !== undefined || frameStepKeys) ? event => {
      if (event.target !== event.currentTarget ||
          event.currentTarget.ownerDocument.activeElement !== event.currentTarget ||
          event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === " " && spaceKeyToPlayOrPause !== undefined) {
        event.preventDefault();
        if (spaceKeyToPlayOrPause && !event.repeat && !event.currentTarget.error)
          void togglePlayback().catch(() => {});
      } else if (frameStepKeys && stepWithKey(event.currentTarget, event.key)) {
        event.preventDefault();
      }
    } : undefined}
    onLoadStart={() => { lastFrame.current = -1; lastTimeUpdate.current = null; }}
    onLoadedData={loadingLayout ? event => markInitialPicture(event.currentTarget) : undefined}
    onCanPlay={loadingLayout ? event => markInitialPicture(event.currentTarget) : undefined}
    onEmptied={event => {
      if (loadingLayout && event.currentTarget.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) setReadySource(null);
      setBuffering(event.currentTarget, false);
      syncPosterPlayback(event.currentTarget);
    }}
    onAbort={event => {
      setBuffering(event.currentTarget, false);
      if (posterLayout) setPausedSeekWait(null);
    }}
    onWaiting={event => {
      const element = event.currentTarget;
      // Do not treat paused seeking or an already recovered, queued event as a stall.
      if (wantsPlayback(element) && element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)
        setBuffering(element, true);
    }}
    onPlaying={event => {
      const element = event.currentTarget;
      if (wantsPlayback(element) && element.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA)
        setBuffering(element, false, true);
    }}
    onError={event => {
      const element = event.currentTarget;
      if (!element.error || failedSource.current?.src === src) return;
      const error = new PreviewMediaError(element.error.code);
      playStart.current = null;
      const result = { src, error };
      failedSource.current = result;
      setFailure(result);
      if (posterLayout) setPausedSeekWait(null);
      setBuffering(element, false);
      if (isPlayerFullscreen(element, container.current)) void element.ownerDocument.exitFullscreen().catch(() => {});
      events.dispatchEvent(new CustomEvent("error", { detail: { ...eventDetail(element), error } }));
    }}
    onPlay={event => {
      const element = event.currentTarget;
      if (posterLayout && wantsPlayback(element)) setPlayedSource(src);
      syncPosterPlayback(element);
      // Native controls and autoplay enter here without going through the ref.
      if (!element.paused && !element.ended && !playStart.current) {
        preparePlay(element);
        playStart.current = { frame: frameAt(element) };
      }
      notify("play", element);
    }}
    onRateChange={event => {
      const element = event.currentTarget;
      if (rateLayout) setDisplayedRate(element.playbackRate);
      if (element.playbackRate === lastRate.current) return;
      lastRate.current = element.playbackRate;
      notify("ratechange", element);
    }}
    onPause={event => {
      const element = event.currentTarget;
      if (element.paused || element.ended) {
        playStart.current = null;
        setBuffering(element, false);
      }
      syncPosterPlayback(element);
      notify("pause", element);
    }}
    onEnded={event => {
      const element = event.currentTarget;
      const last = frameAt(element);
      if (element.ended) {
        setBuffering(element, false);
        playStart.current = null;
        if (restricted) {
          finishRange(element, last);
          return;
        }
        if (moveToBeginningWhenEnded && !element.loop) element.currentTime = 0;
      }
      syncPosterPlayback(element);
      // The event describes the frame that finished, even if already rewound.
      notify("ended", element, last);
    }}
    onTimeUpdate={event => {
      const element = event.currentTarget;
      if (!hasPresentedFrameCallback(element)) updateFrame(element);
      // This deliberately does not piggyback on the per-frame callback. UI
      // consumers get low-frequency progress and can subscribe to seeked separately.
      if (!wantsPlayback(element) || element.seeking || buffering.current) return;
      const previous = lastTimeUpdate.current;
      const now = performance.now();
      const frame = frameAt(element);
      if (previous && (now - previous.at < 250 || previous.frame === frame)) return;
      lastTimeUpdate.current = { frame, at: now };
      notify("timeupdate", element, frame);
    }}
    onSeeking={event => {
      if (posterLayout && rangeEndFrame.current !== null && rawFrame(event.currentTarget) !== rangeEndFrame.current)
        rangeEndFrame.current = null;
      seekWithinRange(event.currentTarget);
      syncPosterPlayback(event.currentTarget);
    }}
    onSeeked={event => {
      if (event.currentTarget.seeking) return;
      markInitialPicture(event.currentTarget);
      syncPosterPlayback(event.currentTarget);
      updateFrame(event.currentTarget);
      notify("seeked", event.currentTarget);
    }}
    onVolumeChange={event => {
      const element = event.currentTarget;
      syncMuteButton(element);
      if (element.muted !== lastMuted.current) {
        lastMuted.current = element.muted;
        events.dispatchEvent(new CustomEvent("mutechange", {
          detail: { ...eventDetail(element), isMuted: element.muted },
        }));
      }
      if (element.volume !== lastVolume.current) {
        lastVolume.current = element.volume;
        if (initialAudio.volumeKey) {
          try {
            element.ownerDocument.defaultView?.localStorage.setItem(initialAudio.volumeKey, String(element.volume));
          } catch {
            // A denied or full store must not interfere with player controls.
          }
        }
      }
      notify("volumechange", element);
    }}>
      {tracks.map(track => <track key={track.src} kind="captions" src={track.src}
        srcLang={track.language} label={track.label ?? (captionTracks ? track.language : "Captions")}
        default={track.default ?? !captionTracks} />)}
    </video>;
  const alert = mediaError && <div role="alert" style={{ width: compositionWidth, ...style }}>
    {errorFallback ? errorFallback({ error: mediaError }) : mediaError.message}
  </div>;

  const visualBuffering = posterWait?.src === src &&
    (bufferStateDelayInMilliseconds === 0 || revealedWait === posterWait);
  const pausedSeekBuffering = showPosterWhenBufferingAndPaused && pausedSeekWait?.src === src &&
    (bufferStateDelayInMilliseconds === 0 || revealedWait === pausedSeekWait);
  const isBuffering = pausedSeekBuffering || (playedSource === src && visualBuffering);
  const playing = !posterPlayback.paused && !posterPlayback.ended;
  const autoHideOverlay = customControlsLayout && Boolean(renderCustomControls) && !controls &&
    Number.isFinite(autoHideCustomControlsAfterMs) && autoHideCustomControlsAfterMs > 0 &&
    autoHideCustomControlsAfterMs <= 2_147_483_647 && playing && !isBuffering && !mediaError;
  const [overlayIdle, setOverlayIdle] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const overlayTimer = useRef<number | null>(null);
  const mouseActive = useRef(false);
  const cancelOverlayTimer = () => {
    if (overlayTimer.current === null) return;
    window.clearTimeout(overlayTimer.current);
    overlayTimer.current = null;
  };
  const scheduleOverlayHide = () => {
    cancelOverlayTimer();
    if (autoHideOverlay && mouseActive.current) {
      overlayTimer.current = window.setTimeout(() => {
        overlayTimer.current = null;
        if (!overlay.current?.contains(document.activeElement)) setOverlayIdle(true);
      }, autoHideCustomControlsAfterMs);
    }
  };
  const refreshOverlay = () => {
    setOverlayIdle(false);
    scheduleOverlayHide();
  };
  useLayoutEffect(() => {
    refreshOverlay();
    return cancelOverlayTimer;
  }, [autoHideOverlay, autoHideCustomControlsAfterMs, src]);
  const overlayHidden = autoHideOverlay && overlayIdle;
  const playButtonVisual = hasCustomPlayButton && !mediaError
    ? renderPlayPauseButton({ playing, isBuffering: playing && visualBuffering }) : null;
  const showLoading = hasLoadingVisual && !mediaError && readySource !== src;
  const showPoster = !showLoading && !mediaError && (pausedSeekBuffering || (isBuffering ? showPosterWhenBuffering
    : !posterPlayback.seeking && (playedSource !== src ? showPosterWhenUnplayed
      : posterPlayback.ended && !moveToBeginningWhenEnded ? showPosterWhenEnded
      : posterPlayback.paused && showPosterWhenPaused)));
  if (!layeredLayout) return <>{picture}{alert}</>;
  const useCompositionSize = posterFillMode === "composition-size";
  const posterWidth = useCompositionSize ? posterSize?.sourceWidth : posterSize?.width;
  const posterHeight = useCompositionSize ? posterSize?.sourceHeight : posterSize?.height;
  const posterScale = posterSize && posterWidth && posterHeight
    ? Math.min(posterSize.width / posterWidth, posterSize.height / posterHeight) : 0;
  return <><div ref={container} className={className}
    onPointerMove={autoHideCustomControlsAfterMs > 0 && customControlsLayout ? (event) => {
      mouseActive.current = event.pointerType === "mouse";
      refreshOverlay();
    } : undefined}
    onPointerDown={autoHideCustomControlsAfterMs > 0 && customControlsLayout ? (event) => {
      mouseActive.current = event.pointerType === "mouse";
      refreshOverlay();
    } : undefined}
    style={{ display: "inline-block", position: "relative", maxWidth: "100%", verticalAlign: "top" }}>
    {picture}
    {showLoading && posterSize && renderLoading &&
      <div style={{ position: "absolute", inset: 0, ...fullscreenBox, pointerEvents: "none" }}>
        {renderLoading({ width: posterSize.width, height: posterSize.height })}
      </div>}
    {showPoster && posterWidth && posterHeight && renderPoster ? <div style={{ position: "absolute", inset: 0, ...fullscreenBox, pointerEvents: "none" }}>
      {useCompositionSize
        ? <div style={{ position: "absolute", left: "50%", top: "50%", width: posterWidth, height: posterHeight,
            transform: `translate(-50%, -50%) scale(${posterScale})` }}>
            {renderPoster({ width: posterWidth, height: posterHeight, isBuffering })}
          </div>
        : renderPoster({ width: posterWidth, height: posterHeight, isBuffering })}
    </div> : null}
    {showClickTarget && !mediaError &&
      <button type="button" aria-label={playing ? "Pause preview" : "Play preview"}
        aria-keyshortcuts="ArrowLeft ArrowRight Home End"
        onClick={event => {
          const wrapper = container.current;
          const element = video.current;
          const pointer = event.nativeEvent as PointerEvent;
          const toggle = () => { void togglePlayback().catch(() => {}); };
          const hasPendingClick = pendingClick.current !== null;
          cancelPendingClick();
          if (!doubleClickToFullscreen || !allowFullscreen || !wrapper?.requestFullscreen ||
              !element || !wrapper.ownerDocument.fullscreenEnabled || event.detail === 0 ||
              pointer.pointerType !== "mouse") {
            toggle();
            return;
          }
          if (event.detail >= 2 && hasPendingClick) {
            // Enter synchronously in the trusted click so browser activation is preserved.
            // Keep the target visible in fullscreen, allowing a second double-click to exit.
            const action = isPlayerFullscreen(element, wrapper) ? wrapper.ownerDocument.exitFullscreen()
              : wrapper.requestFullscreen();
            void action.catch(() => {});
            return;
          }
          pendingClick.current = window.setTimeout(() => {
            pendingClick.current = null;
            if (video.current === element && !element.error) toggle();
          }, 200);
        }}
        onKeyDown={event => {
          const element = video.current;
          if (!element || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return;
          if (stepWithKey(element, event.key)) event.preventDefault();
        }}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", ...fullscreenBox, background: "transparent",
          border: 0, padding: 0, outlineOffset: -3, cursor: "pointer", touchAction: "manipulation",
          ...(playButtonVisual != null && { display: "grid", placeItems: "center" }) }}>
        {playButtonVisual != null && <span inert aria-hidden="true" style={{ pointerEvents: "none" }}>{playButtonVisual}</span>}
      </button>}
    {!mediaError && fullscreenButtonLayout && !controls && allowFullscreen && fullscreenButtonState.available &&
      renderFullscreenButton && <div style={{ position: "absolute", inset: 0, ...fullscreenBox, pointerEvents: "none" }}>
        <button type="button" aria-label={fullscreenButtonState.active ? "Exit fullscreen" : "Enter fullscreen"}
          onClick={async () => {
            const wrapper = container.current;
            const element = video.current;
            if (!wrapper || !element) return;
            try {
              if (isPlayerFullscreen(element, wrapper)) await wrapper.ownerDocument.exitFullscreen();
              else await wrapper.requestFullscreen();
            } catch {
              // A browser may deny individual requests even with the API enabled.
              // Keep the button and the real fullscreen state unchanged.
            }
          }}
          style={{ position: "absolute", top: 4, right: 4, display: "grid", placeItems: "center",
            minWidth: 32, minHeight: 32, padding: 4, border: 0, borderRadius: 4, cursor: "pointer",
            color: "white", background: "rgba(0,0,0,.72)", pointerEvents: "auto", font: "inherit" }}>
          <span inert aria-hidden="true" style={{ pointerEvents: "none" }}>
            {renderFullscreenButton({ isFullscreen: fullscreenButtonState.active }) ??
              (fullscreenButtonState.active ? "↙" : "⛶")}
          </span>
        </button>
      </div>}
    {!controls && !mediaError && ((rateLayout && rateChoices) || (muteLayout && renderMuteButton) || (volumeSliderLayout && renderVolumeSlider)) &&
      <div style={{ position: "absolute", inset: 0, ...fullscreenBox, pointerEvents: "none" }}>
        <div style={{ position: "absolute", top: 4, left: 4, display: "flex",
          alignItems: "center", gap: 4 }}>
        {rateLayout && rateChoices && <select aria-label="Playback speed" value={displayedRate}
          onChange={event => {
            const element = video.current;
            const value = Number(event.currentTarget.value);
            if (element && rateChoices.includes(value)) {
              element.playbackRate = value;
              setDisplayedRate(element.playbackRate);
            }
          }}
          style={{ minHeight: 32, padding: 4,
            border: 0, borderRadius: 4, color: "white", background: "rgba(0,0,0,.85)",
            pointerEvents: "auto", font: "inherit" }}>
          {!rateChoices.includes(displayedRate) && <option value={displayedRate} disabled>{displayedRate}×</option>}
          {rateChoices.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>}
        {muteLayout && renderMuteButton && <div style={{ pointerEvents: "auto" }}>
          {renderMuteButton(muteButtonState)}
        </div>}
        {volumeSliderLayout && renderVolumeSlider && <div style={{ pointerEvents: "auto" }}>
          {renderVolumeSlider({ volume: muteButtonState.volume, setVolume: assignVolume,
            isVertical: false, inputRef: volumeSliderInput })}
        </div>}
        </div>
      </div>}
    {layeredLayout && !mediaError && renderCustomControls &&
      <div style={{ position: "absolute", inset: 0, ...fullscreenBox, pointerEvents: "none" }}>
        <div ref={overlay} onFocus={() => {
          setOverlayIdle(false);
          cancelOverlayTimer();
        }} onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) scheduleOverlayHide();
        }} style={{ position: "absolute", bottom: 0, left: 0, right: 0,
          pointerEvents: overlayHidden ? "none" : "auto", opacity: overlayHidden ? 0 : 1,
          clipPath: overlayHidden ? "inset(50%)" : undefined }}>
          {renderCustomControls()}
        </div>
      </div>}
  </div>{alert}</>;
}
