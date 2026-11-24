import assert from "node:assert/strict";
import test from "node:test";
import {cueFrames, videoFrames} from "./verify-pcm.mjs";
import {verifyVisualMarkers} from "./verify-video.mjs";
const raster = (shift = 0) => {
  const frames = new Uint8Array(videoFrames * 3);
  for (const t of cueFrames) {
    for (let f = t + shift; f < t + shift + 3; f++) frames.set([232, 194, 45], f * 3);
  }
  return frames;
};
test("decodes visible cues from frame colors, not timestamps", () => {
  assert.deepEqual(verifyVisualMarkers(raster()), [[17,19],[871,873],[1717,1719]]);
});
test("rejects early video even when nominal duration and RGB marker count agree", () => {
  assert.throws(()=>verifyVisualMarkers(raster(-1)),/Visual cue frames/);
});
