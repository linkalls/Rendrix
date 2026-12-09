/** A/V snapshots let the browser play the already-muxed audio and video together. */
export function snapshotPageBody(fps: number, firstFrame: number, frameCount: number): string {
  const lastFrame = firstFrame + frameCount - 1;
  if (!Number.isSafeInteger(fps) || fps < 1 || !Number.isSafeInteger(firstFrame) || firstFrame < 0 ||
    !Number.isSafeInteger(frameCount) || frameCount < 1 || !Number.isSafeInteger(lastFrame)) {
    throw new Error("Audio preview did not receive a valid native frame rate and range");
  }
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
    .map(rate => `<option value="${rate}"${rate === 1 ? " selected" : ""}>${rate}×</option>`).join("");
  return '<video controls playsinline preload="metadata" src="./preview.mp4" style="max-width:100%"></video>' +
    `<p id="frame-position">Source frame ${firstFrame} (range ${firstFrame}–${lastFrame})</p>` +
    `<form id="jump"><label>Jump to source frame <input type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button type="submit" disabled>Go</button></form>' +
    `<p><label>Playback speed <select id="speed">${speeds}</select></label></p>` +
    `<script>
(() => {
  const video = document.querySelector("video");
  const form = document.querySelector("#jump");
  const field = form.querySelector("input");
  const go = form.querySelector("button");
  const speed = document.querySelector("#speed");
  const position = document.querySelector("#frame-position");
  const fps = ${fps}, first = ${firstFrame}, last = ${lastFrame};
  function showPosition() {
    const offset = Math.floor(video.currentTime * fps + 1e-7);
    const frame = Math.max(first, Math.min(last, first + offset));
    position.textContent = "Source frame " + frame + " (range " + first + "–" + last + ")";
    field.placeholder = String(frame);
  }
  function updateAvailability() {
    field.disabled = go.disabled = video.readyState < 1 || video.error !== null;
    showPosition();
  }
  for (const event of ["loadedmetadata", "emptied", "error"]) video.addEventListener(event, updateAvailability);
  for (const event of ["timeupdate", "seeked", "ended"]) video.addEventListener(event, showPosition);
  form.addEventListener("submit", event => {
    event.preventDefault();
    const frame = field.valueAsNumber;
    if (field.disabled || !Number.isInteger(frame) || frame < first || frame > last) return;
    // For a nonzero offset seek inside the frame interval, not at its rounded
    // MP4 timestamp boundary. Preserve the current play/pause state.
    const offset = frame - first;
    video.currentTime = offset === 0 ? 0 : (offset + 0.5) / fps;
  });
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
  updateAvailability();
})();
</script>`;
}
