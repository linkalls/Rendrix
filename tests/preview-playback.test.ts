import { expect, test } from "bun:test";
import { createPreviewController, createPreviewPlayback, type FrameClock, type PreviewOutcome, type PreviewRange } from "../packages/rendrix/src/preview";

function fixture(durationInFrames = 12, bounds?: PreviewRange) {
  let now = 0;
  let id = 0;
  const callbacks = new Map<number, (time: number) => void>();
  const sent: { frame: number; finish: (result: PreviewOutcome<number>) => void }[] = [];
  const clock: FrameClock = {
    now: () => now,
    request(callback) { callbacks.set(++id, callback); return id; },
    cancel(handle) { callbacks.delete(handle); },
  };
  const p = createPreviewPlayback<number>({
    durationInFrames,
    request(frame) { return new Promise(finish => { sent.push({ frame, finish }); }); },
  }, 30, clock, bounds);
  const advance = (ms: number) => {
    now = ms;
    const due = [...callbacks.values()];
    callbacks.clear();
    for (const cb of due) cb(now);
  };
  const complete = async (index: number, outcome?: PreviewOutcome<number>) => {
    const item = sent[index]!;
    item.finish(outcome ?? { status: "ready", frame: item.frame, value: item.frame });
    await Promise.resolve();
  };
  return { p, sent, callbacks, advance, complete };
}

test("playback under load avoids starving a slow frame source", async () => {
  const { p, sent, advance, complete } = fixture();
  p.play();
  for (const time of [35, 70, 105, 140, 175]) advance(time);
  expect(sent.map(x => x.frame)).toEqual([0]);
  expect(p.getSnapshot().frame).toBe(5);
  await complete(0);
  advance(210);
  expect(sent.map(x => x.frame)).toEqual([0, 6]);
  p.dispose();
});

test("playback seeks explicitly, then rebases the clock and stops ticking when paused", async () => {
  const { p, sent, advance, complete, callbacks } = fixture();
  p.play();
  advance(70);
  const seek = p.seek(4);
  expect(sent.map(x => x.frame)).toEqual([0, 4]);
  await complete(0, { status: "superseded" });
  await complete(1);
  expect((await seek).status).toBe("ready");
  advance(138);
  expect(sent.map(x => x.frame)).toEqual([0, 4, 6]);
  p.pause();
  expect(callbacks.size).toBe(0);
  await complete(2);
  expect(p.getSnapshot()).toEqual({ mode: "paused", frame: 6 });
});

test("playback holds its final frame through the last interval and restarts", async () => {
  const { p, sent, advance, complete, callbacks } = fixture(2);
  p.play();
  await complete(0);
  advance(35);
  await complete(1);
  expect(p.getSnapshot()).toEqual({ mode: "playing", frame: 1 });
  advance(67);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 1 });
  expect(callbacks.size).toBe(0);
  p.play();
  expect(sent.map(x => x.frame)).toEqual([0, 1, 0]);
  p.dispose();
});

test("loop wraps without cancelling a slow frame and can be disabled mid-pass", async () => {
  const { p, sent, advance, complete, callbacks } = fixture(2);
  expect(p.getLoop()).toBe(false);
  p.setLoop(true);
  p.play();
  await complete(0);
  advance(35);
  advance(67);
  advance(102);
  expect(sent.map(x => x.frame)).toEqual([0, 1]);
  await complete(1);
  advance(134);
  expect(sent.map(x => x.frame)).toEqual([0, 1, 0]);
  expect(p.getSnapshot()).toEqual({ mode: "playing", frame: 0 });
  await complete(2);
  advance(150);
  p.setLoop(false);
  advance(166);
  expect(p.getSnapshot().frame).toBe(0);
  advance(168);
  await complete(3);
  expect(p.getSnapshot()).toEqual({ mode: "playing", frame: 1 });
  advance(202);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 1 });
  expect(callbacks.size).toBe(0);
});

test("single-frame loop never reloads the same image and can end when disabled", async () => {
  const { p, sent, advance, complete } = fixture(1);
  p.setLoop(true);
  p.play();
  await complete(0);
  advance(1000);
  expect(p.getSnapshot()).toEqual({ mode: "playing", frame: 0 });
  expect(sent.map(x => x.frame)).toEqual([0]);
  p.setLoop(false);
  advance(1035);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 0 });
});

test("a failed frame stops playback and a disposed clock ignores late frames", async () => {
  const { p, advance, complete, callbacks } = fixture();
  p.play();
  advance(70);
  const error = new Error("decode");
  await complete(0, { status: "error", frame: 0, error });
  expect(p.getSnapshot()).toEqual({ mode: "paused", frame: 2, error });
  const retry = p.seek(3);
  p.dispose();
  await complete(1);
  await retry;
  expect(callbacks.size).toBe(0);
  expect(p.getSnapshot()).toEqual({ mode: "disposed", frame: 3 });
});

test("a subscriber can pause synchronously during play without starting a load", () => {
  const { p, sent, callbacks } = fixture();
  p.subscribe(() => { if (p.getSnapshot().mode === "playing") p.pause(); });
  p.play();
  expect(p.getSnapshot().mode).toBe("paused");
  expect(sent).toHaveLength(0);
  expect(callbacks.size).toBe(0);
});

test("the controller discards settled stale frames and late values on teardown exactly once", async () => {
  const pending: ((value: string) => void)[] = [];
  const discarded: string[] = [];
  const controller = createPreviewController<string>(
    4,
    () => new Promise(resolve => { pending.push(resolve); }),
    value => { discarded.push(value); },
  );
  const stale = controller.request(0);
  await Promise.resolve();
  const skipped = controller.request(1);
  const latest = controller.request(2);
  expect(await stale).toEqual({ status: "superseded" });
  expect(await skipped).toEqual({ status: "superseded" });
  pending[0]!("stale");
  for (let i = 0; pending.length < 2 && i < 15; i++) await Promise.resolve();
  expect(pending).toHaveLength(2);
  pending[1]!("shown");
  expect(await latest).toEqual({ status: "ready", frame: 2, value: "shown" });
  const draining = controller.request(3);
  for (let i = 0; pending.length < 3 && i < 15; i++) await Promise.resolve();
  expect(pending).toHaveLength(3);
  const disposed = controller.dispose();
  expect(await draining).toEqual({ status: "closed" });
  pending[2]!("late");
  await disposed;
  await controller.dispose();
  expect(discarded).toEqual(["stale", "late"]);
});

test("rate changes preserve subframe progress without cancelling a pending load", async () => {
  const { p, sent, advance, complete } = fixture();
  expect(p.getPlaybackRate()).toBe(1);
  for (const invalid of [0, -1, Infinity, NaN, 2.1]) {
    expect(() => p.setPlaybackRate(invalid)).toThrow(RangeError);
  }
  p.setPlaybackRate(2);
  p.play();
  advance(25); // 1.5 frames at 2×.
  expect(p.getSnapshot().frame).toBe(1);
  p.setPlaybackRate(0.5);
  expect(sent.map(x => x.frame)).toEqual([0]);
  await complete(0);
  advance(58); // 1.995 frames, before the second frame.
  expect(p.getSnapshot().frame).toBe(1);
  await complete(1);
  advance(59);
  expect(sent.map(x => x.frame)).toEqual([0, 1, 2]);
  await complete(2);
  p.pause();
  p.setPlaybackRate(1);
  advance(200);
  expect(p.getSnapshot()).toEqual({ mode: "paused", frame: 2 });
  p.play();
  advance(234);
  expect(p.getSnapshot().frame).toBe(3);
  p.dispose();
});

test("changed speed holds the last image until its new clock interval expires", async () => {
  const { p, advance, complete } = fixture(2);
  p.setPlaybackRate(0.5);
  p.play();
  await complete(0);
  advance(67); // The second frame just started at half speed.
  await complete(1);
  expect(p.getSnapshot().frame).toBe(1);
  p.setPlaybackRate(2);
  advance(83);
  expect(p.getSnapshot().mode).toBe("playing");
  advance(84);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 1 });
});

test("inclusive preview range replaces stale loads, wraps, and replays from In", async () => {
  const { p, sent, advance, complete } = fixture();
  const first = p.seek(0);
  for (const [start, end] of [[-1, 5], [4, 3], [2, 12], [2.5, 8]] as const) {
    expect(() => p.setRange(start, end)).toThrow(RangeError);
  }
  p.setRange(3, 4);
  expect(p.getRange()).toEqual({ start: 3, end: 4 });
  expect(p.getSnapshot().frame).toBe(3);
  await expect(p.seek(2)).rejects.toThrow(RangeError);
  await complete(0);
  await first;
  await complete(1);
  p.setLoop(true);
  p.play();
  advance(35);
  await complete(2);
  advance(67);
  await complete(3);
  expect(p.getSnapshot()).toEqual({ mode: "playing", frame: 3 });
  p.setLoop(false);
  advance(102);
  await complete(4);
  advance(135);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 4 });
  p.play();
  expect(sent.map(x => x.frame)).toEqual([0, 3, 4, 3, 4, 3]);
});


test("an authored preview window is not rebased and cannot grow beyond its fixed bounds", async () => {
  const { p, sent, advance, complete } = fixture(20, { start: 7, end: 9 });
  expect(sent).toEqual([]);
  expect(p.getSnapshot()).toEqual({ mode: "paused", frame: 7 });
  await expect(p.seek(6)).rejects.toThrow("outside");
  expect(() => p.setRange(7, 10)).toThrow("Invalid inclusive preview range");
  expect(() => p.setRange(6, 9)).toThrow("Invalid inclusive preview range");
  expect(() => fixture(20, { start: 5, end: 20 })).toThrow("Invalid inclusive preview bounds");
  p.play();
  expect(sent.map(x => x.frame)).toEqual([7]);
  await complete(0);
  advance(105);
  expect(sent.map(x => x.frame)).toEqual([7, 9]);
  await complete(1);
  expect(p.getSnapshot()).toEqual({ mode: "ended", frame: 9 });
  p.play();
  expect(sent.map(x => x.frame)).toEqual([7, 9, 7]);
  p.dispose();
});
