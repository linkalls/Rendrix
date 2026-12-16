import {createPreviewController, createPreviewPlayback, type FrameClock, type PreviewRange} from "./preview";

export interface BrowserPlayerOptions<T> {
  durationInFrames: number;
  fps: number;
  label: string;
  load(frame: number, signal: AbortSignal): Promise<T>;
  display(surface: HTMLElement, value: T, frame: number): void;
  /** Releases a loaded value that never reached display, not a displayed value. */
  discard?(value: T): void;
  clock?: FrameClock;
  /** Zero-based, like seekTo(). The UI displays one-based frame numbers. */
  initialFrame?: number;
  initialLoop?: boolean;
  /** Inclusive zero-based limits. Clear Range restores these bounds. */
  bounds?: PreviewRange;
  /** Observe initial bounds and user edits in zero-based playback frames. */
  onRangeChange?(range: PreviewRange): void;
  /** Optional source-frame labels for an internally compact playback order. */
  frameLabels?: {
    sourceDuration: number;
    toSource(index: number): number;
    toIndex(source: number): number | undefined;
  };
}

/** Mounts an independent view. The host owns frame loading and painting. */
export function mountBrowserPlayer<T>(host: HTMLElement, options: BrowserPlayerOptions<T>) {
  const first = options.bounds?.start ?? 0;
  const last = options.bounds?.end ?? options.durationInFrames - 1;
  const initialFrame = options.initialFrame ?? first;
  const toSource = (index: number) => options.frameLabels?.toSource(index) ?? index;
  const sourceDuration = options.frameLabels?.sourceDuration ?? options.durationInFrames;
  if (!Number.isSafeInteger(initialFrame) || initialFrame < first || initialFrame > last) {
    throw new RangeError("Initial frame is outside the preview range");
  }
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
    {durationInFrames: options.durationInFrames, request: controller.request}, options.fps, clock, {start: first, end: last},
  );

  playback.setLoop(options.initialLoop === true);

  const root = doc.createElement("section");
  root.setAttribute("aria-label", options.label);
  root.tabIndex = 0;
  root.setAttribute("aria-keyshortcuts", "Space ArrowLeft ArrowRight Home End");
  const surface = doc.createElement("div");
  const toggle = doc.createElement("button");
  toggle.type = "button";
  const scrub = doc.createElement("input");
  scrub.type = "range";
  scrub.min = String(first);
  scrub.max = String(last);
  scrub.step = "1";
  scrub.setAttribute("aria-label", "Frame");
  const jump = doc.createElement("form");
  const jumpLabel = doc.createElement("label");
  const jumpFrame = doc.createElement("input");
  jumpFrame.type = "number";
  jumpFrame.step = "1";
  jumpFrame.required = true;
  jumpLabel.append("Jump to frame ", jumpFrame);
  const jumpButton = doc.createElement("button");
  jumpButton.type = "submit";
  jumpButton.textContent = "Go";
  jump.append(jumpLabel, jumpButton);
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
  const marks = doc.createElement("div");
  marks.setAttribute("role", "group");
  marks.setAttribute("aria-label", "Preview range");
  const markIn = doc.createElement("button");
  const markOut = doc.createElement("button");
  const resetRange = doc.createElement("button");
  for (const [button, label] of [[markIn, "Set In"], [markOut, "Set Out"], [resetRange, "Clear Range"]] as const) {
    button.type = "button";
    button.textContent = label;
    marks.append(button);
  }
  const rangeReadout = doc.createElement("span");
  marks.append(rangeReadout);
  const frameReadout = doc.createElement("span");
  frameReadout.dataset.role = "frame";
  const errorReadout = doc.createElement("p");
  errorReadout.setAttribute("role", "status");
  root.append(surface, toggle, scrub, jump, speed, loopLabel, marks, frameReadout, errorReadout);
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
    const { start, end } = playback.getRange();
    scrub.min = String(start);
    scrub.max = String(end);
    scrub.value = String(snapshot.frame);
    jumpFrame.min = String(toSource(start) + 1);
    jumpFrame.max = String(toSource(end) + 1);
    jumpFrame.placeholder = String(toSource(snapshot.frame) + 1);
    const rangeText = `Frames ${toSource(start) + 1}–${toSource(end) + 1}${
      options.frameLabels ? ` (${end - start + 1} kept)` : ""}`;
    if (rangeReadout.textContent !== rangeText) rangeReadout.textContent = rangeText;
    markIn.disabled = snapshot.mode === "playing" || snapshot.frame === start;
    markOut.disabled = snapshot.mode === "playing" || snapshot.frame === end;
    resetRange.disabled = start === first && end === last;
    scrub.setAttribute("aria-valuetext", `Frame ${toSource(snapshot.frame) + 1} of ${sourceDuration}`);
    if (drawn === undefined) frameReadout.textContent = "No frame displayed";
    else frameReadout.textContent = `Displayed frame: ${toSource(drawn) + 1} of ${sourceDuration}`;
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
    const { start, end } = playback.getRange();
    if (Number.isSafeInteger(target) && target >= start && target <= end) void playback.seek(target);
  };
  const onJumpInput = () => jumpFrame.setCustomValidity("");
  const onJump = (event: SubmitEvent) => {
    event.preventDefault();
    const source = jumpFrame.valueAsNumber - 1;
    const target = options.frameLabels ? options.frameLabels.toIndex(source) : source;
    if (target === undefined) {
      jumpFrame.setCustomValidity("That source frame is not in a kept range.");
      jumpFrame.reportValidity();
      return;
    }
    const { start, end } = playback.getRange();
    if (!Number.isSafeInteger(target) || target < start || target > end) return;
    jumpFrame.value = "";
    void playback.seek(target);
  };
  const onSpeed = () => {
    if (speed.selectedIndex !== -1) playback.setPlaybackRate(Number(speed.value));
  };
  const onLoop = () => playback.setLoop(loop.checked);
  const setRange = (start: number, end: number) => {
    playback.setRange(start, end);
    options.onRangeChange?.(playback.getRange());
    update();
  };
  const onMarkIn = () => setRange(playback.getSnapshot().frame, playback.getRange().end);
  const onMarkOut = () => setRange(playback.getRange().start, playback.getSnapshot().frame);
  const onResetRange = () => setRange(first, last);
  const onKeyDown = (event: KeyboardEvent) => {
    // Leave the button and slider's native keyboard behavior alone.
    if (event.target !== root || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = playback.getSnapshot().frame;
    const { start, end } = playback.getRange();
    switch (event.key) {
      case " ":
        event.preventDefault();
        if (!event.repeat) onToggle();
        return;
      case "ArrowLeft": case "ArrowRight": case "Home": case "End":
        event.preventDefault();
        void playback.seek(event.key === "Home" ? start : event.key === "End" ? end :
          event.key === "ArrowLeft" ? Math.max(start, current - 1) : Math.min(end, current + 1));
    }
  };
  root.addEventListener("keydown", onKeyDown);
  toggle.addEventListener("click", onToggle);
  scrub.addEventListener("input", onScrub);
  jumpFrame.addEventListener("input", onJumpInput);
  jump.addEventListener("submit", onJump);
  speed.addEventListener("change", onSpeed);
  loop.addEventListener("change", onLoop);
  markIn.addEventListener("click", onMarkIn);
  markOut.addEventListener("click", onMarkOut);
  resetRange.addEventListener("click", onResetRange);
  void playback.seek(initialFrame);
  options.onRangeChange?.(playback.getRange());
  update();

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
      jumpFrame.removeEventListener("input", onJumpInput);
      jump.removeEventListener("submit", onJump);
      speed.removeEventListener("change", onSpeed);
      loop.removeEventListener("change", onLoop);
      markIn.removeEventListener("click", onMarkIn);
      markOut.removeEventListener("click", onMarkOut);
      resetRange.removeEventListener("click", onResetRange);
      offFrame();
      offPlayback();
      playback.dispose();
      root.remove();
      teardown = controller.dispose();
      return teardown;
    },
  });
}
