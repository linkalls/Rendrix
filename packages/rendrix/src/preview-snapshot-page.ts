import type { Mp4Chapter } from "./mp4-chapters";

function optionText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A/V snapshots let the browser play the already-muxed audio and video together. */
export function snapshotPageBody(fps: number, firstFrame: number, frameCount: number, initialFrame = firstFrame, initialLoop = false, chapters: readonly Mp4Chapter[] = []): string {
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
    `<video controls playsinline preload="metadata"${initialLoop ? " loop" : ""} src="./preview.mp4" style="max-width:100%"></video>` +
    `<p id="frame-position">Source frame ${firstFrame} (range ${firstFrame}–${lastFrame})</p>` +
    '<p><button id="previous-frame" type="button" disabled>Previous frame</button> ' +
    '<button id="next-frame" type="button" disabled>Next frame</button></p>' +
    `<form id="jump"><label>Jump to source frame <input type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button type="submit" disabled>Go</button></form>' +
    chapterPicker +
    `<p><label>Playback speed <select id="speed">${speeds}</select></label></p>` +
    `<p><label><input id="loop-range" type="checkbox"${initialLoop ? " checked" : ""}> Loop range</label></p>` +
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
  const position = document.querySelector("#frame-position");
  const chapterForm = document.querySelector("#chapter-jump");
  const chapterSelect = chapterForm?.querySelector("select");
  const chapterGo = chapterForm?.querySelector("button");
  const fps = ${fps}, first = ${firstFrame}, last = ${lastFrame};
  const initial = ${initialFrame};
  let initialSeekDone = false;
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
    field.disabled = go.disabled = previous.disabled = next.disabled = loop.disabled = video.readyState < 1 || video.error !== null;
    if (chapterSelect) chapterSelect.disabled = chapterGo.disabled = field.disabled;
    loop.checked = video.loop;
    showPosition();
  }
  function seekFrame(frame) {
    // Seek inside the interval, not at a rounded MP4 timestamp boundary.
    const offset = frame - first;
    video.currentTime = offset === 0 ? 0 : (offset + 0.5) / fps;
    showPosition();
  }
  function step(delta) {
    if (field.disabled) return;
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
  for (const event of ["emptied", "error"]) video.addEventListener(event, updateAvailability);
  for (const event of ["timeupdate", "seeked", "ended"]) video.addEventListener(event, showPosition);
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
  loop.addEventListener("change", () => { video.loop = loop.checked; });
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
