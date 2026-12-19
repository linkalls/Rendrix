import type { Mp4Chapter, TimedMp4Chapter } from "./mp4-chapters";

function optionText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function chapterPicker(choices: readonly { value: number; label: string }[], rangeButton?: "mp4-use-chapter" | "snapshot-use-chapter") {
  if (!choices.length) return "";
  const options = choices.map(({ value, label }) =>
    `<option value="${value}">${optionText(label)}</option>`).join("");
  return '<form id="chapter-jump"><p id="current-chapter"></p>' +
    '<button id="previous-chapter" type="button" disabled>Previous chapter</button> ' +
    '<button id="next-chapter" type="button" disabled>Next chapter</button> ' +
    '<label>Jump to chapter <select disabled>' + options +
    '</select></label> <button type="submit" disabled>Go to chapter</button>' +
    (rangeButton ? ` <button id="${rangeButton}" type="button" disabled>Use chapter range</button>` : "") + '</form>';
}

// Both preview clocks are monotone, but the snapshot's chapter values are
// source frames and a saved file's are milliseconds. Compare saved chapter
// starts in the media element's seconds, not milliseconds round-tripped through
// a float: e.g. (1001 / 1000) * 1000 falls just short of 1001.
const chapterNavigationSource = `
function attachChapters(video, available, clock, seek, clockStart = start => start) {
  const form = document.querySelector("#chapter-jump");
  if (!form) return;
  const select = form.querySelector("select");
  const go = form.querySelector("button[type=submit]");
  const previous = document.querySelector("#previous-chapter");
  const next = document.querySelector("#next-chapter");
  const current = document.querySelector("#current-chapter");
  const entries = Array.from(select.options, option => ({ start: Number(option.value), title: option.textContent }));
  function indexAtPlayhead() {
    const position = clock();
    return entries.findLastIndex(chapter => clockStart(chapter.start) <= position);
  }
  function update() {
    const ready = available();
    const index = ready ? indexAtPlayhead() : -1;
    select.disabled = go.disabled = !ready;
    previous.disabled = !ready || index <= 0;
    next.disabled = !ready || index >= entries.length - 1;
    const title = index >= 0 ? "Current chapter: " + entries[index].title : "";
    if (current.textContent !== title) current.textContent = title;
  }
  function navigate(index) {
    const entry = entries[index];
    if (available() && entry) seek(entry.start);
    update();
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    navigate(select.selectedIndex);
  });
  previous.addEventListener("click", () => navigate(indexAtPlayhead() - 1));
  next.addEventListener("click", () => navigate(indexAtPlayhead() + 1));
  for (const event of ["loadedmetadata", "durationchange", "timeupdate", "seeked", "ended", "emptied", "error"]) {
    video.addEventListener(event, update);
  }
  // Keep the editable destination separate from the live chapter indicator.
  update();
}
`;

function playbackSpeedControl() {
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
    .map(rate => `<option value="${rate}"${rate === 1 ? " selected" : ""}>${rate}×</option>`).join("");
  return `<p><label>Playback speed <select id="speed">${speeds}</select></label></p>`;
}

const playbackSpeedSource = `function attachSpeed(video) {
  const speed = document.querySelector("#speed");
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
}`;

function previewTimeControls() {
  return '<p><button id="copy-preview-time" type="button" disabled>Copy preview time</button> ' +
    '<input id="preview-time-value" type="text" size="12" readonly hidden aria-label="Preview MP4 time in seconds"> ' +
    '<span id="preview-time-status" role="status"></span></p>';
}

function captionSearchControls(hasCaptions: boolean) {
  return (hasCaptions ? '<p><label><input id="caption-visible" type="checkbox" checked> Show subtitles</label></p>' +
      '<details id="caption-search"><summary>Find a caption</summary>' +
      '<p><label>Search captions <input type="search" maxlength="256" disabled></label></p>' +
      '<p id="caption-search-status" role="status"></p><ol id="caption-results"></ol>' +
      '<p><button id="caption-back" type="button" disabled>Previous matches</button> ' +
      '<button id="caption-next" type="button" disabled>Next matches</button></p></details>' : "");
}

// Shared render-preview and file-review controls. Optional hooks let the
// host reset a loop, report a source seek or use an exact saved cue range.
const playbackToolsSource = `function attachPlaybackTools(video, beforeSeek = () => {}, afterSeek = () => {}, useRange) {
  const copyTime = document.querySelector("#copy-preview-time");
  const timeValue = document.querySelector("#preview-time-value");
  const timeStatus = document.querySelector("#preview-time-status");
  let copyingTime = false;
  const unavailable = () => video.readyState < 1 || video.error !== null;
  copyTime.addEventListener("click", async () => {
    const time = video.currentTime;
    if (copyTime.disabled || !Number.isFinite(time) || time < 0) return;
    // Use the packed MP4 clock, not a source frame number or range offset.
    const seconds = time.toFixed(3);
    timeValue.value = seconds;
    timeValue.hidden = false;
    copyingTime = true;
    copyTime.disabled = true;
    timeStatus.textContent = "";
    try {
      await navigator.clipboard.writeText(seconds);
      timeStatus.textContent = "Copied " + seconds + " s on the preview MP4.";
    } catch {
      timeValue.focus();
      timeValue.select();
      timeStatus.textContent = "Copy the selected time manually (preview MP4 seconds).";
    } finally {
      copyingTime = false;
      copyTime.disabled = video.readyState < 1 || video.error !== null;
    }
  });
  // Use the same clipped/retimed cues as the VTT, independent of the user's
  // native text-track visibility. Never insert caption text as HTML.
  const captionSearch = document.querySelector("#caption-search");
  const captionQuery = captionSearch?.querySelector("input");
  const captionStatus = document.querySelector("#caption-search-status");
  const captionResults = document.querySelector("#caption-results");
  const captionBack = document.querySelector("#caption-back");
  const captionNext = document.querySelector("#caption-next");
  const pageSize = 20;
  const captionPicker = document.querySelector("#caption-track-select");
  const captionVisible = document.querySelector("#caption-visible");
  function applyCaptionVisibility() {
    const selected = video.querySelector("track")?.track;
    if (selected && captionVisible) selected.mode = captionVisible.checked ? "showing" : "hidden";
  }
  captionVisible?.addEventListener("change", applyCaptionVisibility);
  // Native player controls can also change the mode. Read the current track
  // rather than a removed track whose deferred change event may still fire.
  if (captionVisible) video.textTracks.addEventListener("change", () => {
    const selected = video.querySelector("track")?.track;
    if (selected) captionVisible.checked = selected.mode === "showing";
  });
  let captionIndex = null, captionRequest = null, captionPage = 0;
  const searchText = text => text.normalize("NFKC").toLowerCase().replace(/\\s+/gu, " ").trim();
  function updateCaptionAvailability() {
    if (!captionResults) return;
    for (const button of captionResults.querySelectorAll("button")) {
      button.disabled = unavailable() || (button.hasAttribute("data-caption-range") &&
        (!Number.isFinite(video.duration) || Number(button.dataset.captionEndMs) > Math.floor(video.duration * 1000 + 1e-6)));
    }
  }
  function showCaptionMatches() {
    if (captionIndex === null) return;
    const query = searchText(captionQuery.value);
    const matches = captionIndex.filter(row => row.search.includes(query));
    const start = captionPage * pageSize, end = Math.min(start + pageSize, matches.length);
    captionResults.replaceChildren();
    captionBack.disabled = start === 0;
    captionNext.disabled = end >= matches.length;
    captionStatus.textContent = end === 0 ? (query ? "No matching captions." : "No captions in this preview.")
      : "Showing " + (start + 1) + "–" + end + " of " + matches.length + " captions.";
    for (const { text, startMs, endMs } of matches.slice(start, end)) {
      const item = document.createElement("li");
      const jump = document.createElement("button");
      jump.type = "button";
      jump.setAttribute("data-caption-jump", "");
      const seconds = (startMs / 1000).toFixed(3);
      jump.textContent = seconds + "s · " + text;
      jump.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;text-align:start;max-width:100%";
      jump.disabled = unavailable();
      jump.addEventListener("click", () => {
        if (unavailable() || startMs / 1000 >= video.duration) return;
        beforeSeek();
        video.currentTime = startMs / 1000;
        afterSeek();
      });
      item.append(jump);
      if (useRange && Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs >= 0 && endMs > startMs) {
        const range = document.createElement("button");
        range.type = "button";
        range.setAttribute("data-caption-range", "");
        range.dataset.captionEndMs = String(endMs);
        range.textContent = "Use range";
        range.setAttribute("aria-label", "Use caption range from " + seconds + " to " + (endMs / 1000).toFixed(3) + " seconds");
        range.addEventListener("click", () => useRange(startMs, endMs));
        item.append(" ", range);
      }
      captionResults.append(item);
    }
    updateCaptionAvailability();
  }
  async function loadCaptionSearch() {
    if (!captionSearch?.open || captionIndex !== null || captionRequest !== null) return;
    const request = new AbortController();
    captionRequest = request;
    captionStatus.textContent = "Loading captions…";
    try {
      const route = captionPicker ? "./subtitle/" + captionPicker.value + ".json" : "./caption-cues.json";
      const response = await fetch(route, {cache:"no-store", signal:request.signal});
      if (!response.ok) throw new Error("Captions unavailable");
      const cues = await response.json();
      if (captionRequest !== request) return;
      captionIndex = cues.map(cue => ({ ...cue, search: searchText(cue.text) }));
      showCaptionMatches();
      captionQuery.disabled = false;
    } catch {
      if (captionRequest !== request) return;
      captionIndex = null;
      captionStatus.textContent = "Could not load captions. Close and reopen to retry.";
    } finally {
      if (captionRequest === request) captionRequest = null;
    }
  }
  captionSearch?.addEventListener("toggle", loadCaptionSearch);
  if (captionPicker) {
    const trackStatus = document.querySelector("#caption-track-status");
    function showSelectedTrack() {
      const oldTrack = video.querySelector("track");
      if (oldTrack) {
        oldTrack.track.mode = "disabled";
        oldTrack.remove();
      }
      const track = document.createElement("track");
      track.kind = "captions";
      track.label = captionPicker.selectedOptions[0].textContent;
      track.src = "./subtitle/" + captionPicker.value + ".vtt";
      const download = document.querySelector("#preview-caption-download");
      if (download) download.href = track.src;
      trackStatus.textContent = "Loading subtitle track…";
      track.addEventListener("load", () => {
        if (track.isConnected) trackStatus.textContent = "";
      }, {once:true});
      track.addEventListener("error", () => {
        if (track.isConnected) trackStatus.textContent = "Could not load this subtitle track.";
      }, {once:true});
      video.append(track);
      applyCaptionVisibility();
      captionRequest?.abort();
      captionRequest = null;
      captionIndex = null;
      captionPage = 0;
      captionQuery.disabled = captionBack.disabled = captionNext.disabled = true;
      captionResults.replaceChildren();
      captionStatus.textContent = "";
      void loadCaptionSearch();
    }
    captionPicker.addEventListener("change", showSelectedTrack);
    showSelectedTrack();
  } else applyCaptionVisibility();
  captionQuery?.addEventListener("input", () => { captionPage = 0; showCaptionMatches(); });
  captionBack?.addEventListener("click", () => { captionPage--; showCaptionMatches(); });
  captionNext?.addEventListener("click", () => { captionPage++; showCaptionMatches(); });
  return () => {
    copyTime.disabled = unavailable() || copyingTime;
    updateCaptionAvailability();
  };
}
`;

type ReviewCaptionTracks = { tracks: readonly { value: number; label: string; key?: string }[]; initial: number };

function subtitlePicker(picker: ReviewCaptionTracks | undefined) {
  if (!picker) return "";
  const options = picker.tracks.map(({ value, label, key }) =>
    `<option value="${value}"${key && /^[a-f0-9]{64}$/.test(key) ? ` data-track-key="${key}"` : ""}${value === picker.initial ? " selected" : ""}>${optionText(label)}</option>`).join("");
  return '<p><label>Subtitle track <select id="caption-track-select">' + options +
    '</select></label> <span id="caption-track-status" role="status"></span></p>';
}

export const maxReviewWavMs = 120_000;

export function existingMp4PageBody(hasCaptions: boolean, chapters: readonly TimedMp4Chapter[] = [], subtitleTracks?: ReviewCaptionTracks,
  audioTracks?: readonly { value: number; label: string }[]) {
  return '<h1>Review an existing MP4</h1>' +
    '<p>Playback uses the original file. No render or re-encode.</p>' +
    '<video controls playsinline preload="metadata" src="./preview.mp4" style="max-width:100%">' +
    (hasCaptions ? '<track kind="captions" label="Captions" src="./captions.vtt" default>' : "") +
    '</video><p id="playback-status" role="status"></p>' +
    playbackSpeedControl() +
    previewTimeControls() +
    '<p><button id="bookmark-time" type="button" disabled>Bookmark current time</button> ' +
    '<span id="bookmark-time-status" role="status"></span></p>' +
    '<p><button id="mp4-download-still" type="button" disabled title="Pause on a decoded picture to save it without subtitle overlays">Download still (PNG)</button> ' +
    '<span id="mp4-download-still-status" role="status"></span></p>' +
    '<form id="mp4-loop"><fieldset disabled><legend>Repeat a section</legend>' +
    '<p><label>Start (seconds) <input id="mp4-loop-start" type="number" min="0" step="0.001" required></label> ' +
    '<button id="mp4-mark-start" type="button">Mark current time as start</button></p>' +
    '<p><label>End (seconds) <input id="mp4-loop-end" type="number" min="0" step="0.001" required></label> ' +
    '<button id="mp4-mark-end" type="button">Mark current time as end</button></p>' +
    '<p><button id="mp4-loop-play" type="submit">Repeat section</button> ' +
    '<button id="mp4-loop-clear" type="button" disabled>Stop repeating</button> ' +
    '<button id="mp4-copy-retake" type="button" disabled>Copy retake times</button> ' +
    '<button id="mp4-bookmark-range" type="button" disabled>Bookmark section</button>' +
    (audioTracks && audioTracks.length > 1 ? ' <label>Audio track for WAV and retakes <select id="mp4-wav-track">' +
      audioTracks.map(({value, label}) => `<option value="${value}">${optionText(label)}</option>`).join("") + '</select></label>' : '') +
    ' <button id="mp4-download-retake-audio" type="button" disabled title="AAC-LC track, up to two minutes">Download section audio (WAV)</button> ' +
    '<span id="mp4-retake-audio-status" role="status"></span>' +
    (hasCaptions || subtitleTracks ? ' <button id="mp4-download-retake-captions" type="button" disabled>Download section subtitles (SRT)</button> ' +
      '<span id="mp4-retake-caption-status" role="status"></span>' : '') +
    '</p>' +
    '<p><input id="mp4-retake-value" type="text" size="52" style="max-width:100%;box-sizing:border-box" readonly hidden aria-label="Audio replacement flags"> ' +
    '<span id="mp4-retake-status" role="status"></span></p>' +
    '<p id="mp4-loop-status" role="status">Choose at least 0.25 seconds on the original MP4 clock.</p></fieldset></form>' +
    chapterPicker(chapters.map(({ startMs, title }) => ({ value: startMs, label: title })), "mp4-use-chapter") +
    subtitlePicker(subtitleTracks) +
    captionSearchControls(hasCaptions || subtitleTracks !== undefined) +
    `<script>
(() => {
  const video = document.querySelector("video");
  ${playbackSpeedSource}
  attachSpeed(video);
  ${playbackToolsSource}
  const updatePlaybackTools = attachPlaybackTools(video, clearSelection, undefined,
    (startMs, endMs) => useReviewRange(startMs, endMs, "Caption"));
  const unavailable = () => video.readyState < 1 || video.error !== null || !Number.isFinite(video.duration) || video.duration <= 0;
  const bookmark = document.querySelector("#bookmark-time");
  const bookmarkStatus = document.querySelector("#bookmark-time-status");
  const stillButton = document.querySelector("#mp4-download-still");
  const stillStatus = document.querySelector("#mp4-download-still-status");
  let savingStill = false;
  function stillAllowed() {
    return !unavailable() && video.readyState >= 2 && video.paused && !video.seeking &&
      video.videoWidth > 0 && video.videoHeight > 0 && video.videoWidth * video.videoHeight <= 16777216 &&
      Number.isFinite(video.currentTime) && video.currentTime >= 0;
  }
  function updateStill() { stillButton.disabled = savingStill || !stillAllowed(); }
  for (const event of ["loadeddata", "loadedmetadata", "canplay", "resize", "play", "pause", "seeking", "seeked", "ended", "emptied", "error"]) {
    video.addEventListener(event, updateStill);
  }
  stillButton.addEventListener("click", async () => {
    if (savingStill || !stillAllowed()) return;
    const time = video.currentTime.toFixed(3);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    savingStill = true;
    updateStill();
    stillStatus.textContent = "Preparing still…";
    try {
      const pixels = canvas.getContext("2d", { alpha: false });
      if (!pixels) throw new Error("Canvas unavailable");
      // Copy synchronously before awaiting the PNG encoder. Later seeks can't
      // change what was drawn, and the media element is never moved or paused.
      pixels.drawImage(video, 0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!(png instanceof Blob) || png.type !== "image/png") throw new Error("PNG unavailable");
      saveSectionBlob(png, "rendrix-review-" + time + "s.png");
      stillStatus.textContent = "Still from " + time + " s ready.";
    } catch {
      stillStatus.textContent = "Could not save this decoded picture.";
    } finally {
      canvas.width = canvas.height = 0;
      savingStill = false;
      updateStill();
    }
  });
  updateStill();
  let restoringBookmark = true;
  function restoreBookmark() {
    if (!restoringBookmark || unavailable()) return;
    restoringBookmark = false;
    const params = new URL(location.href).searchParams;
    const starts = params.getAll("range-start"), ends = params.getAll("range-end");
    const secondsPattern = /^[0-9]{1,9}(?:[.][0-9]{1,3})?$/;
    if (starts.length === 1 && ends.length === 1 && secondsPattern.test(starts[0]) && secondsPattern.test(ends[0])) {
      const a = Number(starts[0]), b = Number(ends[0]);
      if (insideMedia(a, b)) {
        useReviewRange(Math.round(a * 1000), Math.round(b * 1000), "Bookmarked");
        video.currentTime = a;
        return;
      }
    }
    const values = params.getAll("time");
    if (values.length === 0 && chapterSelect) {
      const chapters = params.getAll("chapter");
      if (chapters.length !== 1 || !/^[1-9][0-9]?$/.test(chapters[0])) return;
      const index = Number(chapters[0]) - 1;
      if (index >= chapterSelect.options.length) return;
      chapterSelect.selectedIndex = index;
      const range = selectedChapterRange();
      if (range) {
        useReviewRange(range.start, range.end, "Chapter");
        video.currentTime = range.start / 1000;
      }
      return;
    }
    if (values.length !== 1 || !secondsPattern.test(values[0])) return;
    const seconds = Number(values[0]);
    if (seconds <= video.duration) video.currentTime = seconds;
  }
  bookmark.addEventListener("click", () => {
    if (bookmark.disabled || unavailable() || !Number.isFinite(video.currentTime)) return;
    const ms = Math.min(Math.round(video.currentTime * 1000), Math.floor(video.duration * 1000));
    const seconds = (ms / 1000).toFixed(3);
    const url = new URL(location.href);
    url.searchParams.delete("chapter");
    url.searchParams.delete("range-start");
    url.searchParams.delete("range-end");
    url.searchParams.set("time", seconds);
    history.replaceState(history.state, "", url);
    bookmarkStatus.textContent = "Bookmarked " + seconds + " s for this review session.";
  });
  const sectionForm = document.querySelector("#mp4-loop");
  const sectionFields = sectionForm.querySelector("fieldset");
  const startField = document.querySelector("#mp4-loop-start");
  const endField = document.querySelector("#mp4-loop-end");
  const markStart = document.querySelector("#mp4-mark-start");
  const markEnd = document.querySelector("#mp4-mark-end");
  const repeat = document.querySelector("#mp4-loop-play");
  const stop = document.querySelector("#mp4-loop-clear");
  const retake = document.querySelector("#mp4-copy-retake");
  const rangeBookmark = document.querySelector("#mp4-bookmark-range");
  const downloadCaptions = document.querySelector("#mp4-download-retake-captions");
  const captionDownloadStatus = document.querySelector("#mp4-retake-caption-status");
  const downloadAudio = document.querySelector("#mp4-download-retake-audio");
  const audioTrack = document.querySelector("#mp4-wav-track");
  const audioDownloadStatus = document.querySelector("#mp4-retake-audio-status");
  let downloadingCaptions = false, downloadingAudio = false;
  const maxAudioMs = ${maxReviewWavMs};
  const retakeValue = document.querySelector("#mp4-retake-value");
  const retakeStatus = document.querySelector("#mp4-retake-status");
  const sectionStatus = document.querySelector("#mp4-loop-status");
  const sectionHint = sectionStatus.textContent;
  const chapterSelect = document.querySelector("#chapter-jump select");
  const chapterRange = document.querySelector("#mp4-use-chapter");
  let selection = null, tick = null, copyingRetake = false, rangeRevision = 0;
  function cancelTick() {
    if (tick !== null) cancelAnimationFrame(tick);
    tick = null;
  }
  function clearSelection() {
    if (!selection) return;
    selection = null;
    cancelTick();
    sectionStatus.textContent = sectionHint;
    update();
  }
  function wrapSelection() {
    if (selection && !video.paused && !video.ended && !video.seeking && video.currentTime >= selection.end) {
      video.currentTime = selection.start;
    }
  }
  function armTick() {
    if (tick !== null || !selection || video.paused || video.ended || video.error) return;
    tick = requestAnimationFrame(() => {
      tick = null;
      wrapSelection();
      armTick();
    });
  }
  function playSelection(current) {
    video.currentTime = current.start;
    void video.play().catch(() => {
      if (selection !== current) return;
      clearSelection();
      sectionStatus.textContent = "Could not start repeat playback.";
    });
  }
  function insideMedia(a, b) {
    return !unavailable() && Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b > a &&
      b <= video.duration + 1e-9;
  }
  function refreshRetake() {
    rangeBookmark.disabled = startField.validity.stepMismatch || endField.validity.stepMismatch ||
      !insideMedia(startField.valueAsNumber, endField.valueAsNumber);
    retake.disabled = copyingRetake || rangeBookmark.disabled;
    if (downloadCaptions) downloadCaptions.disabled = downloadingCaptions || rangeBookmark.disabled;
    if (audioTrack) audioTrack.disabled = downloadingAudio || copyingRetake;
    downloadAudio.disabled = ${audioTracks?.length === 0} || downloadingAudio || rangeBookmark.disabled ||
      Math.round(endField.valueAsNumber * 1000) - Math.round(startField.valueAsNumber * 1000) > maxAudioMs;
  }
  function rangeChanged() {
    rangeRevision++;
    retakeStatus.textContent = retakeValue.value = "";
    retakeValue.hidden = true;
    refreshRetake();
  }
  function useReviewRange(startMs, endMs, label) {
    const a = startMs / 1000, b = endMs / 1000;
    if (!insideMedia(a, b)) return;
    // Do not move the playhead or pad a short range to make it loopable.
    clearSelection();
    startField.value = a.toFixed(3);
    endField.value = b.toFixed(3);
    sectionStatus.textContent = b - a >= 0.25 - 1e-9
      ? label + " range loaded. Repeat it or copy its retake times."
      : label + " range loaded. It is too short to repeat, but you can copy its retake times.";
    rangeChanged();
  }
  function selectedChapterRange() {
    if (!chapterSelect || chapterSelect.selectedIndex < 0 || unavailable()) return null;
    const nextOption = chapterSelect.options[chapterSelect.selectedIndex + 1];
    const start = Number(chapterSelect.value);
    // Embedded chapters are contiguous. Keep millisecond precision and do
    // not round the final boundary past the browser’s actual media duration.
    const end = nextOption ? Number(nextOption.value) : Math.floor(video.duration * 1000);
    return insideMedia(start / 1000, end / 1000) ? { start, end } : null;
  }
  chapterSelect?.addEventListener("change", update);
  chapterRange?.addEventListener("click", () => {
    const range = selectedChapterRange();
    if (range) useReviewRange(range.start, range.end, "Chapter");
  });
  rangeBookmark.addEventListener("click", () => {
    if (rangeBookmark.disabled) return;
    const start = startField.valueAsNumber.toFixed(3), end = endField.valueAsNumber.toFixed(3);
    const url = new URL(location.href);
    url.searchParams.delete("chapter");
    url.searchParams.delete("time");
    url.searchParams.set("range-start", start);
    url.searchParams.set("range-end", end);
    history.replaceState(history.state, "", url);
    bookmarkStatus.textContent = "Bookmarked " + start + "–" + end + " s for this review session.";
  });
  function saveSectionBlob(blob, name) {
    const downloadUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = name;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 1500);
    }
  }
  downloadAudio.addEventListener("click", async () => {
    if (downloadAudio.disabled) return;
    const start = startField.valueAsNumber, end = endField.valueAsNumber;
    const url = new URL("./section.wav", location.href);
    url.searchParams.set("startMs", String(Math.round(start * 1000)));
    url.searchParams.set("endMs", String(Math.round(end * 1000)));
    if (audioTrack) url.searchParams.set("audioTrack", audioTrack.value);
    downloadingAudio = true;
    refreshRetake();
    audioDownloadStatus.textContent = "Preparing section audio…";
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        const messages = {
          404: "The selected audio track was not found.",
          409: "The source MP4 changed. Restart the review before downloading.",
          422: "Could not extract audio. Check FFmpeg and that the selected track is continuous, zero-start mono/stereo AAC-LC.",
          503: "Audio extraction is busy or the review is closing.",
          504: "Audio extraction timed out. Use extract-audio on the command line.",
        };
        audioDownloadStatus.textContent = messages[response.status] || "Could not prepare section audio (HTTP " + response.status + ").";
        return;
      }
      saveSectionBlob(await response.blob(), "retake.wav");
      audioDownloadStatus.textContent = "Section audio ready.";
    } catch {
      audioDownloadStatus.textContent = "Could not download section audio.";
    } finally {
      downloadingAudio = false;
      refreshRetake();
    }
  });
  downloadCaptions?.addEventListener("click", async () => {
    if (downloadCaptions.disabled) return;
    const start = startField.valueAsNumber, end = endField.valueAsNumber;
    if (!insideMedia(start, end)) return;
    const picker = document.querySelector("#caption-track-select");
    const url = new URL(picker ? "./subtitle/" + picker.value + ".srt" : "./captions.srt", location.href);
    url.searchParams.set("startMs", String(Math.round(start * 1000)));
    url.searchParams.set("endMs", String(Math.round(end * 1000)));
    downloadingCaptions = true;
    refreshRetake();
    captionDownloadStatus.textContent = "Preparing section subtitles…";
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        captionDownloadStatus.textContent = response.status === 409
          ? "The source MP4 changed. Restart the review before downloading."
          : "Could not prepare section subtitles (HTTP " + response.status + ").";
        return;
      }
      const bytes = await response.arrayBuffer();
      saveSectionBlob(new Blob([bytes], { type: "application/octet-stream" }), "retake.srt");
      captionDownloadStatus.textContent = bytes.byteLength ? "Section subtitles ready."
        : "No cues in this section. An empty SRT was prepared.";
    } catch {
      captionDownloadStatus.textContent = "Could not prepare section subtitles. Check the local review terminal.";
    } finally {
      downloadingCaptions = false;
      refreshRetake();
    }
  });
  if (audioTrack) audioTrack.addEventListener("change", rangeChanged);
  retake.addEventListener("click", async () => {
    if (retake.disabled || !insideMedia(startField.valueAsNumber, endField.valueAsNumber)) return;
    const flags = "--at " + startField.valueAsNumber.toFixed(3) + " --until " + endField.valueAsNumber.toFixed(3) +
      (audioTrack ? " --audio-stream-index " + audioTrack.value : "");
    const revision = rangeRevision;
    retakeValue.value = flags;
    retakeValue.hidden = false;
    copyingRetake = true;
    refreshRetake();
    try {
      await navigator.clipboard.writeText(flags);
      if (revision === rangeRevision) retakeStatus.textContent = "Copied replace-audio flags.";
    } catch {
      if (revision !== rangeRevision) return;
      retakeValue.focus();
      retakeValue.select();
      retakeStatus.textContent = "Copy the selected flags manually.";
    } finally {
      copyingRetake = false;
      refreshRetake();
    }
  });
  for (const field of [startField, endField]) field.addEventListener("input", () => {
    sectionStatus.textContent = sectionHint;
    rangeChanged();
  });
  function markTime(field) {
    if (field.disabled || unavailable()) return;
    const milliseconds = Math.min(Math.round(video.currentTime * 1000), Math.floor(video.duration * 1000));
    field.value = (milliseconds / 1000).toFixed(3);
    sectionStatus.textContent = sectionHint;
    rangeChanged();
  }
  markStart.addEventListener("click", () => markTime(startField));
  markEnd.addEventListener("click", () => markTime(endField));
  sectionForm.addEventListener("submit", event => {
    event.preventDefault();
    if (unavailable() || selection !== null) return;
    const a = startField.valueAsNumber, b = endField.valueAsNumber;
    if (!insideMedia(a, b) || b - a < 0.25 - 1e-9) {
      sectionStatus.textContent = "Choose a start and end inside the video, at least 0.25 seconds apart.";
      return;
    }
    selection = { start: a, end: b };
    sectionStatus.textContent = "Repeating " + a.toFixed(3) + "–" + b.toFixed(3) + " s.";
    update();
    playSelection(selection);
  });
  stop.addEventListener("click", clearSelection);
  for (const name of ["play", "playing", "seeked"]) video.addEventListener(name, armTick);
  video.addEventListener("timeupdate", wrapSelection);
  video.addEventListener("pause", cancelTick);
  video.addEventListener("seeking", () => {
    if (selection && (video.currentTime < selection.start - 0.001 || video.currentTime >= selection.end)) clearSelection();
  });
  video.addEventListener("ended", () => { if (selection) playSelection(selection); });
  for (const name of ["emptied", "error"]) video.addEventListener(name, clearSelection);
  ${chapterNavigationSource}
  attachChapters(video, () => !unavailable(), () => video.currentTime, start => {
    // These offsets are on the existing file's clock, not authored frames.
    if (start / 1000 >= video.duration) return;
    clearSelection();
    video.currentTime = start / 1000;
  // Chromium can quantize a requested 1.001 s seek to 1.000999 s. Allow
  // that one-microsecond difference without rounding earlier sub-ms seeks up.
  }, start => (start * 1000 - 1) / 1_000_000);
  function update() {
    updatePlaybackTools();
    bookmark.disabled = sectionFields.disabled = unavailable();
    if (chapterRange) chapterRange.disabled = selectedChapterRange() === null;
    startField.disabled = endField.disabled = markStart.disabled = markEnd.disabled = repeat.disabled = selection !== null;
    stop.disabled = selection === null;
    refreshRetake();
  }
  for (const event of ["loadedmetadata", "durationchange"]) video.addEventListener(event, restoreBookmark);
  for (const event of ["loadedmetadata", "durationchange", "emptied", "error"]) video.addEventListener(event, update);
  const problem = document.querySelector("#playback-status");
  video.addEventListener("error", () => {
    problem.textContent = "Could not play this MP4. Check that your browser supports its codecs.";
  });
  restoreBookmark();
  update();
})();
</script>`;
}

/** A/V snapshots let the browser play the already-muxed audio and video together. */
export function snapshotPageBody(fps: number, firstFrame: number, frameCount: number, initialFrame = firstFrame, initialLoop = false, chapters: readonly Mp4Chapter[] = [], hasCaptions = false,
  sourceRanges?: readonly { startFrame: number; endFrame: number }[], canSaveSourceFrame = false, subtitleTracks?: ReviewCaptionTracks): string {
  const ranges = sourceRanges ?? [{ startFrame: firstFrame, endFrame: firstFrame + frameCount }];
  const lastFrame = (ranges.at(-1)?.endFrame ?? 0) - 1;
  if (!Number.isSafeInteger(fps) || fps < 1 || !Number.isSafeInteger(firstFrame) || firstFrame < 0 ||
    !Number.isSafeInteger(frameCount) || frameCount < 1 || !Number.isSafeInteger(lastFrame)) {
    throw new Error("Audio preview did not receive a valid native frame rate and range");
  }
  let frames = 0;
  let priorEnd = firstFrame;
  const map = ranges.map(({startFrame, endFrame}) => {
    if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame)
        || startFrame < priorEnd || endFrame <= startFrame) {
      throw new RangeError("Invalid kept source ranges for audio preview");
    }
    const entry = [startFrame, endFrame, frames] as const;
    frames += endFrame - startFrame;
    priorEnd = endFrame;
    return entry;
  });
  if (map[0]?.[0] !== firstFrame || frames !== frameCount) {
    throw new RangeError("Kept source ranges do not match the verified audio preview");
  }
  if (!Number.isSafeInteger(initialFrame) || !map.some(([a,b]) => initialFrame >= a && initialFrame < b)) {
    throw new RangeError("Initial preview frame must be inside the source frame range");
  }
  const sourceAt = (offset: number) => {
    const window = map.find(([a,b,at]) => offset >= at && offset < at + b - a);
    if (!window) throw new RangeError("Preview chapter is outside the kept source frames");
    return window[0] + offset - window[2];
  };
  const rangeLabel = map.map(([a,b]) => a + "–" + (b - 1)).join(", ");
  const chapterMenu = chapterPicker(chapters.map(({ startFrame, title }) => ({ value: sourceAt(startFrame), label: title })), "snapshot-use-chapter");
  return '<section id="snapshot" tabindex="0" aria-label="Audio and video preview" aria-describedby="snapshot-shortcuts">' +
    `<video controls playsinline preload="metadata"${initialLoop ? " loop" : ""} src="./preview.mp4" style="max-width:100%">` +
    (hasCaptions && !subtitleTracks ? '<track kind="captions" label="Captions" src="./captions.vtt" default>' : "") +
    '</video>' +
    '<p><a download="rendrix-preview.mp4" href="./preview.mp4">Download preview MP4</a>' +
    (hasCaptions ? ' · <a id="preview-caption-download" download="rendrix-preview.vtt" href="./captions.vtt">Download captions (VTT)</a>' : '') +
    '</p>' +
    (canSaveSourceFrame ? '<p><button id="save-source-frame" type="button" disabled>Save source frame PNG</button> ' +
      '<span id="save-source-status" role="status"></span></p>' : "") +
    previewTimeControls() +
    `<p id="frame-position">Source frame ${firstFrame} (range ${rangeLabel})</p>` +
    '<p><button id="previous-frame" type="button" disabled>Previous frame</button> ' +
    '<button id="next-frame" type="button" disabled>Next frame</button> ' +
    '<button id="bookmark-frame" type="button" disabled>Bookmark current frame</button> ' +
    '<span id="bookmark-status" role="status"></span></p>' +
    `<form id="jump"><label>Jump to source frame <input type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button type="submit" disabled>Go</button></form>' +
    chapterMenu +
    subtitlePicker(subtitleTracks) +
    captionSearchControls(hasCaptions || subtitleTracks !== undefined) +
    playbackSpeedControl() +
    `<p><label><input id="loop-range" type="checkbox"${initialLoop ? " checked" : ""}> Loop range</label></p>` +
    '<form id="loop-selection"><fieldset><legend>Listen to a selection</legend>' +
    `<label>First source frame <input id="loop-first" type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button id="loop-in" type="button" disabled>Set In</button> ' +
    `<label>Last source frame <input id="loop-last" type="number" min="${firstFrame}" max="${lastFrame}" step="1" required disabled></label> ` +
    '<button id="loop-out" type="button" disabled>Set Out</button> ' +
    '<button id="loop-play" type="submit" disabled>Play selection on repeat</button> ' +
    '<button id="loop-clear" type="button" disabled>Clear selection loop</button>' +
    '<p id="loop-status" role="status">Choose at least 0.25 seconds. Both frame numbers are included.</p></fieldset></form>' +
    '<p><label>Export range (zero-based) <input id="snapshot-export-frames" size="32" readonly></label> ' +
    '<button id="snapshot-copy-frames" type="button" disabled>Copy export range</button> ' +
    '<button id="snapshot-bookmark-range" type="button" disabled>Bookmark selection</button> ' +
    '<span id="snapshot-export-status" role="status"></span></p>' +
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
  const bookmark = document.querySelector("#bookmark-frame");
  const bookmarkStatus = document.querySelector("#bookmark-status");
  const chapterSelect = document.querySelector("#chapter-jump select");
  const chapterRange = document.querySelector("#snapshot-use-chapter");
  const loop = document.querySelector("#loop-range");
  const selectionForm = document.querySelector("#loop-selection");
  const loopFirst = document.querySelector("#loop-first");
  const loopLast = document.querySelector("#loop-last");
  const loopIn = document.querySelector("#loop-in");
  const loopOut = document.querySelector("#loop-out");
  const loopPlay = document.querySelector("#loop-play");
  const loopClear = document.querySelector("#loop-clear");
  const loopStatus = document.querySelector("#loop-status");
  const exportFrames = document.querySelector("#snapshot-export-frames");
  const copyFrames = document.querySelector("#snapshot-copy-frames");
  const bookmarkRange = document.querySelector("#snapshot-bookmark-range");
  const exportStatus = document.querySelector("#snapshot-export-status");
  let copyingFrames = false;
  const position = document.querySelector("#frame-position");
  const saveFrame = document.querySelector("#save-source-frame");
  const saveStatus = document.querySelector("#save-source-status");
  let savingFrame = false;
  const fps = ${fps}, first = ${firstFrame}, last = ${lastFrame};
  const initial = ${initialFrame};
  const ranges = ${JSON.stringify(map)};
  const frames = ${frameCount};
  const label = ${JSON.stringify(rangeLabel)};
  function sourceAt(offset) {
    for (const [start, end, at] of ranges) if (offset < at + end - start) return start + offset - at;
    return last;
  }
  function offsetOf(frame) {
    if (!Number.isSafeInteger(frame)) return -1;
    for (const [start, end, at] of ranges) if (frame >= start && frame < end) return at + frame - start;
    return -1;
  }
  let initialSeekDone = false;
  let selection = null;
  let animation = null;
  const selectionHint = "Choose at least 0.25 seconds. Both frame numbers are included.";
  function currentFrame() {
    const offset = Math.floor(video.currentTime * fps + 1e-7);
    return sourceAt(Math.max(0, Math.min(frames - 1, offset)));
  }
  function showPosition() {
    const frame = currentFrame();
    position.textContent = "Source frame " + frame + " (range " + label + ")";
    field.placeholder = String(frame);
  }
  function selectedBounds() {
    const a = loopFirst.value === "" && !loopFirst.validity.badInput ? first : loopFirst.valueAsNumber;
    const b = loopLast.value === "" && !loopLast.validity.badInput ? last : loopLast.valueAsNumber;
    return offsetOf(a) >= 0 && offsetOf(b) >= 0 && a <= b ? [a, b] : null;
  }
  function updateExportRange() {
    const bounds = selectedBounds();
    const parts = bounds ? ranges.flatMap(([start, end]) => {
      const [a, b] = bounds;
      const low = Math.max(start, a), high = Math.min(end - 1, b);
      return low <= high ? [low + "-" + high] : [];
    }) : [];
    exportFrames.value = parts.length ? "--frames " + parts.join(",") : "";
    copyFrames.disabled = field.disabled || copyingFrames || !parts.length;
    bookmarkRange.disabled = field.disabled || !parts.length;
  }
  function updateAvailability() {
    const unavailable = video.readyState < 1 || video.error !== null;
    field.disabled = go.disabled = previous.disabled = next.disabled = bookmark.disabled = unavailable;
    loop.disabled = loopFirst.disabled = loopLast.disabled = loopIn.disabled = loopOut.disabled =
      loopPlay.disabled = unavailable || selection !== null;
    loopClear.disabled = unavailable || selection === null;
    if (chapterRange) chapterRange.disabled = unavailable;
    if (saveFrame) saveFrame.disabled = unavailable || savingFrame;
    updateExportRange();
    updatePlaybackTools();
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
    const offset = offsetOf(frame);
    if (offset < 0) return;
    video.currentTime = offset === 0 ? 0 : (offset + 0.5) / fps;
    showPosition();
  }
  function step(delta) {
    if (field.disabled) return;
    clearSelection();
    video.pause();
    const at = offsetOf(currentFrame());
    const target = Math.max(0, Math.min(frames - 1, at + delta));
    if (at !== target) seekFrame(sourceAt(target));
  }
  function initializePosition() {
    if (!initialSeekDone && video.readyState >= 1 && !video.error) {
      initialSeekDone = true;
      const params = new URL(location.href).searchParams;
      const parseFrame = key => {
        const value = params.get(key);
        return value !== null && /^[0-9]+$/.test(value) ? Number(value) : -1;
      };
      const frame = parseFrame("frame"), a = parseFrame("frame-in"), b = parseFrame("frame-out");
      const bookmarked = offsetOf(a) >= 0 && offsetOf(b) >= 0 && a <= b;
      if (bookmarked) {
        loopFirst.value = String(a);
        loopLast.value = String(b);
      }
      const start = bookmarked ? a : offsetOf(frame) >= 0 ? frame : initial;
      if (start !== first) seekFrame(start);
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
    const start = offsetOf(a);
    const end = offsetOf(b);
    if (loopPlay.disabled || start < 0 || end < start || (end - start + 1) / fps < 0.25) {
      if (!loopPlay.disabled) loopStatus.textContent = selectionHint;
      return;
    }
    selection = { start: start / fps, end: (end + 1) / fps };
    video.loop = false;
    updateAvailability();
    loopStatus.textContent = "Repeating source frames " + a + "–" + b + ".";
    video.currentTime = selection.start;
    void video.play().catch(clearSelection);
  });
  function changedExportBounds() {
    exportStatus.textContent = "";
    updateExportRange();
  }
  function useCaptionFrames(startMs, endMs) {
    if (field.disabled || !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
        startMs < 0 || endMs <= startMs) return;
    // The subtitle is on the packed MP4 clock and the end is exclusive.
    // Include only kept source frames whose display intervals overlap it.
    const start = Math.floor(startMs * fps / 1000);
    const end = Math.min(frames - 1, Math.ceil(endMs * fps / 1000) - 1);
    selectExportFrames(start, end, "Caption");
  }
  function selectExportFrames(start, end, label) {
    if (field.disabled || start < 0 || start > end || end >= frames) return;
    clearSelection();
    loopFirst.value = String(sourceAt(start));
    loopLast.value = String(sourceAt(end));
    changedExportBounds();
    loopStatus.textContent = (end - start + 1) / fps >= 0.25
      ? label + " frames selected. Repeat them or copy the export range."
      : label + " frames selected. Too short for repeat playback; copy the export range instead.";
  }
  chapterRange?.addEventListener("click", () => {
    if (chapterRange.disabled || chapterSelect.selectedIndex < 0) return;
    const start = offsetOf(Number(chapterSelect.value));
    const next = chapterSelect.options[chapterSelect.selectedIndex + 1];
    // Chapter starts are displayed in source frames, but chapter bounds are
    // contiguous on the packed preview clock. The next start is exclusive.
    const end = (next ? offsetOf(Number(next.value)) : frames) - 1;
    selectExportFrames(start, end, "Chapter");
  });
  loopFirst.addEventListener("input", changedExportBounds);
  loopLast.addEventListener("input", changedExportBounds);
  loopIn.addEventListener("click", () => { loopFirst.value = String(currentFrame()); changedExportBounds(); });
  loopOut.addEventListener("click", () => { loopLast.value = String(currentFrame()); changedExportBounds(); });
  copyFrames.addEventListener("click", async () => {
    if (copyFrames.disabled) return;
    const value = exportFrames.value;
    copyingFrames = true;
    copyFrames.disabled = true;
    exportStatus.textContent = "";
    try {
      await navigator.clipboard.writeText(value);
      if (exportFrames.value === value) exportStatus.textContent = "Copied export range.";
    } catch {
      if (exportFrames.value === value) {
        exportFrames.focus();
        exportFrames.select();
        exportStatus.textContent = "Copy the selected export range manually.";
      }
    } finally {
      copyingFrames = false;
      updateExportRange();
    }
  });
  loopClear.addEventListener("click", clearSelection);
  saveFrame?.addEventListener("click", async () => {
    if (saveFrame.disabled) return;
    const frame = currentFrame();
    savingFrame = true;
    updateAvailability();
    saveStatus.textContent = "Rendering source frame " + frame + "…";
    try {
      const res = await fetch("./source-frame/" + frame + ".png");
      if (res.status === 409) {
        saveStatus.textContent = "Another source frame is rendering. Try again when it finishes.";
        return;
      }
      if (!res.ok || res.headers.get("Content-Type") !== "image/png") throw new Error("PNG unavailable");
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "rendrix-source-frame-" + frame + ".png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      saveStatus.textContent = "PNG ready for source frame " + frame + ".";
    } catch {
      saveStatus.textContent = "Could not save source frame " + frame + ". Check the local preview terminal.";
    } finally {
      savingFrame = false;
      updateAvailability();
    }
  });
  bookmarkRange.addEventListener("click", () => {
    const bounds = selectedBounds();
    if (bookmarkRange.disabled || !bounds) return;
    const [a, b] = bounds;
    const url = new URL(location.href);
    url.searchParams.delete("frame");
    url.searchParams.set("frame-in", String(a));
    url.searchParams.set("frame-out", String(b));
    history.replaceState(history.state, "", url);
    exportStatus.textContent = "Bookmarked source frames " + a + "–" + b + " for this preview session.";
  });
  bookmark.addEventListener("click", () => {
    if (bookmark.disabled) return;
    const frame = currentFrame();
    const url = new URL(location.href);
    url.searchParams.delete("frame-in");
    url.searchParams.delete("frame-out");
    url.searchParams.set("frame", String(frame));
    history.replaceState(history.state, "", url);
    bookmarkStatus.textContent = "Bookmarked source frame " + frame + " for this preview session.";
  });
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
  field.addEventListener("input", () => field.setCustomValidity(""));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const frame = field.valueAsNumber;
    if (field.disabled) return;
    if (offsetOf(frame) < 0) {
      field.setCustomValidity("This source frame was skipped. Choose a kept frame: " + label);
      field.reportValidity();
      return;
    }
    seekFrame(frame);
  });
  // Play the same already-trimmed MP4, so its audio follows the picture.
  // The checkbox is not a request to render or change the bounds.
  loop.addEventListener("change", () => { if (!selection) video.loop = loop.checked; });
  ${playbackSpeedSource}
  attachSpeed(video);
  ${playbackToolsSource}
  const updatePlaybackTools = attachPlaybackTools(video, clearSelection, showPosition, useCaptionFrames);
  ${chapterNavigationSource}
  attachChapters(video, () => video.readyState >= 1 && !video.error, currentFrame, seekFrame);
  initializePosition();
})();
</script>`;
}
