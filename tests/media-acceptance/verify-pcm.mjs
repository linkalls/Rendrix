import assert from "node:assert/strict";

export const fps = 29;
export const sampleRate = 48000;
export const videoFrames = 1740;
export const cueFrames = [17, 871, 1717];
const block = 240; // 5 ms. Each cue is audible for 100 ms.
const limitMs = 25; // Less than one frame at 29 fps (34.48 ms).

/** Validates decoded little endian f32 stereo. sampleZeroTime is required from ffprobe. */
export function verifyPcm(bytes, sampleZeroTime) {
  assert.ok(Number.isFinite(sampleZeroTime) && Math.abs(sampleZeroTime) < 0.1,
    "Missing or unexpected audio start timestamp");
  assert.equal(bytes.byteLength % 8, 0, "Truncated stereo PCM");
  const n = bytes.byteLength / 8;
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.ok(Math.abs(n - videoFrames * sampleRate / fps) <= 2048,
    "Decoded audio duration is not 60 seconds within two codec frames");
  const starts = [];
  let rightRun = null;
  let leftSilentBlocks = 0;
  for (let i = 0; i + block <= n; i += block) {
    let r = 0, l = 0;
    for (let j = i; j < i + block; ++j) {
      l += pcm.getFloat32(j * 8, true) ** 2;
      r += pcm.getFloat32(j * 8 + 4, true) ** 2;
    }
    assert.ok(Number.isFinite(r + l), "Nonfinite decoded sample");
    if (l / block < 0.0003) ++leftSilentBlocks;
    const audible = r / block >= 0.008;
    if (audible && rightRun === null) rightRun = i;
    else if (!audible && rightRun !== null) {
      if (i - rightRun >= 3 * block) starts.push(rightRun);
      rightRun = null;
    }
  }
  assert.equal(rightRun, null, "Right pulse did not end");
  assert.ok(leftSilentBlocks <= 6, "Background fell silent over the timeline");
  assert.equal(starts.length, cueFrames.length, "Unexpected count of independently detected audio pulses");
  const offsetsMs = starts.map((sample, k) => (sampleZeroTime + sample / sampleRate - cueFrames[k] / fps) * 1000);
  assert.ok(offsetsMs.every(x => Math.abs(x) <= limitMs), `Audio is out of sync: ${offsetsMs.map(x => x.toFixed(2))} ms`);
  const driftMs = offsetsMs.at(-1) - offsetsMs[0];
  assert.ok(Math.abs(driftMs) <= limitMs, `Audio drifts by ${driftMs.toFixed(2)} ms`);
  return { sampleCount: n, offsetsMs, driftMs };
}

export function synthPcm(delaysMs = [0, 0, 0]) {
  const frames = Math.round(videoFrames * sampleRate / fps);
  const bytes = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i++) bytes.writeFloatLE(0.08 * Math.sin(2 * Math.PI * 330 * i / sampleRate), i * 8);
  for (const [k, frame] of cueFrames.entries()) {
    const start = Math.round((frame / fps + delaysMs[k] / 1000) * sampleRate);
    for (let i = 0; i < 4800; ++i) bytes.writeFloatLE(0.65 * Math.sin(2 * Math.PI * 940 * i / sampleRate), (start + i) * 8 + 4);
  }
  return bytes;
}
