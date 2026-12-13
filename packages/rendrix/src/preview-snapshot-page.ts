import type { Mp4Chapter } from "./mp4-chapters";

function optionText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A/V snapshots let the browser play the already-muxed audio and video together. */
export function snapshotPageBody(fps: number, firstFrame: number, frameCount: number, initialFrame = firstFrame, initialLoop = false, chapters: readonly Mp4Chapter[] = [], hasCaptions = false): string {
  const lastFrame = firstFrame + frameCount - 1;
  if (!Number.isSafeInteger(fps) || fps < 1 || !Number.isSafeInteger(firstFrame) || firstFrame < 0 ||
    !Number.isSafeInteger(frameCount) || frameCount < 1 || !Number.isSafeInteger(lastFrame)) {
    throw new Error("Audio preview did not receive a valid native frame rate and range");
  }
  if (!Number.isSafeInteger(initialFrame) || initialFrame < firstFrame || initialFrame > lastFrame) {
    throw new RangeError("Initial preview frame must be inside the source frame range");
  }
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
    .map(rate => `<option value="${rate}"${rate === 1 ? " selected" : ""}>${rate}×</option>`).join("");
  const chapterOptions = chapters.map(({ startFrame, title }) =>
    `<option value="${firstFrame + startFrame}">${optionText(title)}</option>`).join("");
  const chapterPicker = !chapterOptions ? "" :
    '<form id="chapter-jump"><label>Jump to chapter <select disabled>' + chapterOptions +
    '</select></label> <button type="submit" disabled>Go to chapter</button></form>';
  return '<section id="snapshot" tabindex="0" aria-label="Audio and video preview" aria-describedby="snapshot-shortcuts">' +
    `<video controls playsinline preload="metadata"${initialLoop ? " loop" : ""} src="./preview.mp4" style="max-width:100%">` +
    (hasCaptions ? '<track kind="captions" label="Captions" src="./captions.vtt" default>' : "") +
    '</video>' +
    `<p id="frame-position">Source frame ${firstFrame} (range ${firstFrame}–${lastFrame})</p>` +
    '<p><button id="previous-frame" type="button" disabled>Previous frame</button> ' +
    '<button id="next-frame" type="button" disabled>Next frame</button></p>' +
    `<form id="jump"><label>Jump to source frame <input type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button type="submit" disabled>Go</button></form>' +
    chapterPicker +
    `<p><label>Playback speed <select id="speed">${speeds}</select></label></p>` +
    `<p><label><input id="loop-range" type="checkbox"${initialLoop ? " checked" : ""}> Loop range</label></p>` +
    '<form id="loop-selection"><fieldset><legend>Listen to a selection</legend>' +
    `<label>First source frame <input id="loop-first" type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button id="loop-in" type="button" disabled>Set In</button> ' +
    `<label>Last source frame <input id="loop-last" type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button id="loop-out" type="button" disabled>Set Out</button> ' +
    '<button id="loop-play" type="submit" disabled>Play selection on repeat</button> ' +
    '<button id="loop-clear" type="button" disabled>Clear selection loop</button>' +
    '<p id="loop-status" role="status">Choose at least 0.25 seconds. Both frame numbers are included.</p></fieldset></form>' +
    '<p id="snapshot-shortcuts">Focus this preview: Space plays or pauses, Left/Right steps one frame, Home/End jumps to the range edges.</p></section>' +
    `<script>
(() => {
  const root = document.querySelector("#snapshot");
  const video = document.querySelector("video");
  const form = document.querySelector("#jump");
  const field = form.querySelector("input");
  const go = form.querySelector("button");
  const previous = document.querySelector("#previous-frame");
  const next = document.querySelector("#next-frame");
  const speed = document.querySelector("#speed");
  const loop = document.querySelector("#loop-range");
  const selectionForm = document.querySelector("#loop-selection");
  const loopFirst = document.querySelector("#loop-first");
  const loopLast = document.querySelector("#loop-last");
  const loopIn = document.querySelector("#loop-in");
  const loopOut = document.querySelector("#loop-out");
  const loopPlay = document.querySelector("#loop-play");
  const loopClear = document.querySelector("#loop-clear");
  const loopStatus = document.querySelector("#loop-status");
  const position = document.querySelector("#frame-position");
  const chapterForm = document.querySelector("#chapter-jump");
  const chapterSelect = chapterForm?.querySelector("select");
  const chapterGo = chapterForm?.querySelector("button");
  const fps = ${fps}, first = ${firstFrame}, last = ${lastFrame};
  const initial = ${initialFrame};
  let initialSeekDone = false;
  let selection = null;
  let animation = null;
  const selectionHint = "Choose at least 0.25 seconds. Both frame numbers are included.";
  function currentFrame() {
    const offset = Math.floor(video.currentTime * fps + 1e-7);
    return Math.max(first, Math.min(last, first + offset));
  }
  function showPosition() {
    const frame = currentFrame();
    position.textContent = "Source frame " + frame + " (range " + first + "–" + last + ")";
    field.placeholder = String(frame);
  }
  function updateAvailability() {
    const unavailable = video.readyState < 1 || video.error !== null;
    field.disabled = go.disabled = previous.disabled = next.disabled = unavailable;
    loop.disabled = loopFirst.disabled = loopLast.disabled = loopIn.disabled = loopOut.disabled =
      loopPlay.disabled = unavailable || selection !== null;
    loopClear.disabled = unavailable || selection === null;
    if (chapterSelect) chapterSelect.disabled = chapterGo.disabled = field.disabled;
    if (!selection) video.loop = loop.checked;
    showPosition();
  }
  function cancelSelectionTick() {
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
  }
  function clearSelection() {
    if (!selection) return;
    selection = null;
    cancelSelectionTick();
    loopStatus.textContent = selectionHint;
    updateAvailability();
  }
  function selectionTick() {
    animation = null;
    if (!selection || video.paused || video.ended || video.error) return;
    if (!video.seeking && video.currentTime >= selection.end) {
      video.currentTime = selection.start;
    }
    animation = requestAnimationFrame(selectionTick);
  }
  function armSelection() {
    if (selection && animation === null && !video.paused) {
      animation = requestAnimationFrame(selectionTick);
    }
  }
  function seekFrame(frame) {
    clearSelection();
    // Seek inside the interval, not at a rounded MP4 timestamp boundary.
    const offset = frame - first;
    video.currentTime = offset === 0 ? 0 : (offset + 0.5) / fps;
    showPosition();
  }
  function step(delta) {
    if (field.disabled) return;
    clearSelection();
    video.pause();
    const frame = currentFrame();
    const target = Math.max(first, Math.min(last, frame + delta));
    if (frame !== target) seekFrame(target);
  }
  function initializePosition() {
    if (!initialSeekDone && video.readyState >= 1 && !video.error) {
      initialSeekDone = true;
      if (initial !== first) seekFrame(initial);
    }
    updateAvailability();
  }
  video.addEventListener("loadedmetadata", initializePosition);
  for (const event of ["emptied", "error"]) video.addEventListener(event, () => {
    clearSelection();
    updateAvailability();
  });
  for (const event of ["timeupdate", "seeked", "ended"]) video.addEventListener(event, showPosition);
  for (const event of ["play", "playing", "seeked"]) video.addEventListener(event, armSelection);
  video.addEventListener("pause", cancelSelectionTick);
  video.addEventListener("seeking", () => {
    // A native scrub outside A/B should leave the selection, not fight the seek.
    if (selection && (video.currentTime < selection.start - 0.001 || video.currentTime >= selection.end)) {
      clearSelection();
    }
  });
  video.addEventListener("ended", () => {
    if (!selection) return;
    video.currentTime = selection.start;
    void video.play().catch(clearSelection);
  });
  selectionForm.addEventListener("submit", event => {
    event.preventDefault();
    const a = loopFirst.valueAsNumber;
    const b = loopLast.valueAsNumber;
    if (loopPlay.disabled || !Number.isInteger(a) || !Number.isInteger(b) || a < first || b > last ||
        b < a || (b - a + 1) / fps < 0.25) {
      if (!loopPlay.disabled) loopStatus.textContent = selectionHint;
      return;
    }
    selection = { start: (a - first) / fps, end: (b - first + 1) / fps };
    video.loop = false;
    updateAvailability();
    loopStatus.textContent = "Repeating source frames " + a + "–" + b + ".";
    video.currentTime = selection.start;
    void video.play().catch(clearSelection);
  });
  loopIn.addEventListener("click", () => { loopFirst.value = String(currentFrame()); });
  loopOut.addEventListener("click", () => { loopLast.value = String(currentFrame()); });
  loopClear.addEventListener("click", clearSelection);
  previous.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  root.addEventListener("keydown", event => {
    // Do not steal arrow keys from the number field, menu, or video controls.
    if (field.disabled || event.target !== root || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    switch (event.key) {
      case " ":
        event.preventDefault();
        if (!event.repeat) {
          if (video.paused) void video.play().catch(() => {});
          else video.pause();
        }
        break;
      case "ArrowLeft": case "ArrowRight":
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
        break;
      case "Home": case "End":
        event.preventDefault();
        video.pause();
        seekFrame(event.key === "Home" ? first : last);
        break;
    }
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const frame = field.valueAsNumber;
    if (field.disabled || !Number.isInteger(frame) || frame < first || frame > last) return;
    seekFrame(frame);
  });
  chapterForm?.addEventListener("submit", event => {
    event.preventDefault();
    const frame = Number(chapterSelect.value);
    if (chapterSelect.disabled || !Number.isInteger(frame) || frame < first || frame > last) return;
    seekFrame(frame);
  });
  // Play the same already-trimmed MP4, so its audio follows the picture.
  // The checkbox is not a request to render or change the bounds.
  loop.addEventListener("change", () => { if (!selection) video.loop = loop.checked; });
  speed.addEventListener("change", () => {
    const selected = Number(speed.value);
    if (selected >= 0.25 && selected <= 2) video.playbackRate = selected;
  });
  video.addEventListener("ratechange", () => {
    const value = String(video.playbackRate);
    let custom = speed.querySelector("option[data-native]");
    if (custom) custom.remove();
    if (!Array.from(speed.options).some(option => option.value === value)) {
      custom = document.createElement("option");
      custom.dataset.native = "";
      custom.value = value;
      custom.textContent = value + "×";
      speed.append(custom);
    }
    speed.value = value;
  });
  initializePosition();
})();
</script>`;
}
