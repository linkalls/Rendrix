import assert from "node:assert/strict";
import test from "node:test";
import {fps, synthPcm, verifyPcm} from "./verify-pcm.mjs";
test("accepts an independently detected cue at each 29 fps boundary", () => {
  const report=verifyPcm(synthPcm(),0);
  assert.equal(report.sampleCount,2880000);
  assert.ok(report.offsetsMs.every(v=>Math.abs(v)<5));
});
test("rejects one-frame offset rather than accepting the expected marker count alone", () => {
  assert.throws(()=>verifyPcm(synthPcm([1000/fps,0,0]),0),/out of sync/);
});
test("rejects cumulative drift and nonzero stream delay", () => {
  assert.throws(()=>verifyPcm(synthPcm([0,0,50]),0),/out of sync/);
  assert.throws(()=>verifyPcm(synthPcm(),0.04),/out of sync/);
});
