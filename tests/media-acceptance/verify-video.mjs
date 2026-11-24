import assert from "node:assert/strict";
import {cueFrames, videoFrames} from "./verify-pcm.mjs";

/** Input is decoded 1×1 RGB24 per frame from the enclosed marker region. */
export function verifyVisualMarkers(rgb) {
  assert.equal(rgb.length, videoFrames * 3, "Decoded frame count");
  const events = [];
  let start = null;
  for (let i = 0; i < videoFrames; i++) {
    const [r, g, b] = rgb.subarray(i * 3, i * 3 + 3);
    const bright = r > 160 && g > 130 && b < 120;
    if (bright && start === null) start = i;
    if (!bright && start !== null) {
      events.push([start, i - 1]);
      start = null;
    }
  }
  assert.equal(start, null, "Unterminated visual marker");
  assert.deepEqual(events, cueFrames.map(f => [f, f + 2]), "Visual cue frames decoded from MP4");
  return events;
}
