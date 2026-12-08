import {createPreviewController, createPreviewPlayback, type FrameClock} from "./preview";

export interface BrowserPlayerOptions<T> {
  durationInFrames: number;
  fps: number;
  label: string;
  load(frame: number, signal: AbortSignal): Promise<T>;
  display(surface: HTMLElement, value: T, frame: number): void;
  /** Releases a loaded value that never reached display, not a displayed value. */
  discard?(value: T): void;
  clock?: FrameClock;
}

/** Mounts an independent view. The host owns frame loading and painting. */
export function mountBrowserPlayer<T>(host: HTMLElement, options: BrowserPlayerOptions<T>) {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  if (!view && !options.clock) throw new Error("Preview requires a window or an explicit frame clock");
  const clock = options.clock ?? {
    now: () => view!.performance.now(),
    request: (callback: FrameRequestCallback) => view!.requestAnimationFrame(callback),
    cancel: (id: number) => view!.cancelAnimationFrame(id),
  };
  const controller = createPreviewController(options.durationInFrames, options.load, options.discard);
  const playback = createPreviewPlayback(
    {durationInFrames: options.durationInFrames, request: controller.request}, options.fps, clock,
  );

  const root = doc.createElement("section");
  root.setAttribute("aria-label", options.label);
  root.tabIndex = 0;
  root.setAttribute("aria-keyshortcuts", "Space ArrowLeft ArrowRight Home End");
  const surface = doc.createElement("div");
  const toggle = doc.createElement("button");
  toggle.type = "button";
  const scrub = doc.createElement("input");
  scrub.type = "range";
  scrub.min = "0";
  scrub.max = String(options.durationInFrames - 1);
  scrub.step = "1";
  scrub.setAttribute("aria-label", "Frame");
  const speed = doc.createElement("select");
  speed.setAttribute("aria-label", "Playback speed");
  for (const rate of [0.25, 0.5, 1, 1.5, 2]) {
    const option = doc.createElement("option");
    option.value = String(rate);
    option.textContent = `${rate}×`;
    speed.append(option);
  }
  speed.value = String(playback.getPlaybackRate());
  const loopLabel = doc.createElement("label");
  const loop = doc.createElement("input");
  loop.type = "checkbox";
  loop.checked = playback.getLoop();
  loopLabel.append(loop, " Loop");
  const frameReadout = doc.createElement("span");
  frameReadout.dataset.role = "frame";
  const errorReadout = doc.createElement("p");
  errorReadout.setAttribute("role", "status");
  root.append(surface, toggle, scrub, speed, loopLabel, frameReadout, errorReadout);
  host.append(root);

  let disposed = false;
  let teardown: Promise<void> | undefined;
  let drawn: number | undefined;
  let displayFailed = false;
  const loadFailed = () => controller.getSnapshot().status === "error" || "error" in playback.getSnapshot();
  const update = () => {
    if (disposed) return;
    const snapshot = playback.getSnapshot();
    toggle.textContent = snapshot.mode === "playing" ? "Pause" : displayFailed || loadFailed() ? "Retry" : snapshot.mode === "ended" ? "Replay" : "Play";
    scrub.value = String(snapshot.frame);
    scrub.setAttribute("aria-valuetext", `Frame ${snapshot.frame + 1} of ${options.durationInFrames}`);
    if (drawn === undefined) frameReadout.textContent = "No frame displayed";
    else frameReadout.textContent = `Displayed frame: ${drawn + 1} of ${options.durationInFrames}`;
    const error = displayFailed ? "Could not display frame." : loadFailed() ? "Could not load frame." : "";
    if (errorReadout.textContent !== error) errorReadout.textContent = error;
  };

  const offFrame = controller.subscribe(() => {
    const state = controller.getSnapshot();
    if (disposed) return;
    if (state.status !== "ready") { update(); return; }
    try {
      options.display(surface, state.displayed.value, state.displayed.frame);
      drawn = state.displayed.frame;
      displayFailed = false;
    } catch {
      displayFailed = true;
      playback.pause();
    }
    update();
  });
  let previous = playback.getSnapshot();
  const offPlayback = playback.subscribe(() => {
    const next = playback.getSnapshot();
    const before = previous;
    previous = next;
    update();
    const emit = (name: string, detail = { frame: next.frame }) =>
      root.dispatchEvent(new CustomEvent(name, { detail }));
    if (next.frame !== before.frame) emit("frameupdate");
    if (next.mode !== before.mode && next.mode !== "disposed") {
      emit(next.mode === "playing" ? "play" : next.mode === "ended" ? "ended" : "pause");
    }
  });
  const onToggle = () => {
    if (playback.getSnapshot().mode === "playing") playback.pause();
    else if (displayFailed || loadFailed()) {
      void playback.seek(playback.getSnapshot().frame);
    } else playback.play();
  };
  const onScrub = () => {
    const target = scrub.valueAsNumber;
    if (Number.isSafeInteger(target) && target >= 0 && target < options.durationInFrames) void playback.seek(target);
  };
  const onSpeed = () => {
    if (speed.selectedIndex !== -1) playback.setPlaybackRate(Number(speed.value));
  };
  const onLoop = () => playback.setLoop(loop.checked);
  const onKeyDown = (event: KeyboardEvent) => {
    // Leave the button and slider's native keyboard behavior alone.
    if (event.target !== root || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = playback.getSnapshot().frame;
    const last = options.durationInFrames - 1;
    switch (event.key) {
      case " ":
        event.preventDefault();
        if (!event.repeat) onToggle();
        return;
      case "ArrowLeft": case "ArrowRight": case "Home": case "End":
        event.preventDefault();
        void playback.seek(event.key === "Home" ? 0 : event.key === "End" ? last :
          event.key === "ArrowLeft" ? Math.max(0, current - 1) : Math.min(last, current + 1));
    }
  };
  root.addEventListener("keydown", onKeyDown);
  toggle.addEventListener("click", onToggle);
  scrub.addEventListener("input", onScrub);
  speed.addEventListener("change", onSpeed);
  loop.addEventListener("change", onLoop);
  update();
  void playback.seek(0);

  return Object.freeze({
    root,
    play: playback.play,
    pause: playback.pause,
    seekTo: playback.seek,
    getCurrentFrame: () => playback.getSnapshot().frame,
    isPlaying: () => playback.getSnapshot().mode === "playing",
    addEventListener: root.addEventListener.bind(root),
    removeEventListener: root.removeEventListener.bind(root),
    dispose(): Promise<void> {
      if (teardown) return teardown;
      disposed = true;
      root.removeEventListener("keydown", onKeyDown);
      toggle.removeEventListener("click", onToggle);
      scrub.removeEventListener("input", onScrub);
      speed.removeEventListener("change", onSpeed);
      loop.removeEventListener("change", onLoop);
      offFrame();
      offPlayback();
      playback.dispose();
      root.remove();
      teardown = controller.dispose();
      return teardown;
    },
  });
}
