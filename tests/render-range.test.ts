import { test, expect } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const input = "tests/fixture.tsx";

test.skipIf(!engine)("range export matches full native RGBA and rebases encoded video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-range-"));
  try {
    const full = join(dir, "full.rgba");
    const slice = join(dir, "slice.rgba");
    const base = { input, engine, renderer: "cpu" as const };
    await render({ ...base, out: join(dir, "full.mp4"), rawFrames: full });
    const result = await render({
      ...base, out: join(dir, "slice.mp4"), rawFrames: slice, startFrame: 1, endFrame: 3,
    });
    const stream = result.probe.streams[0];
    const stride = stream.width * stream.height * 4;
    expect(await Bun.file(slice).arrayBuffer()).toEqual(await Bun.file(full).slice(stride, stride * 3).arrayBuffer());
    expect(stream.nb_read_frames).toBe("2");
    expect(Number(stream.start_time)).toBe(0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("cancellation preserves an existing output and reaps the staged export", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-abort-"));
  const out = join(dir, "protected.mp4");
  const controller = new AbortController();
  let tornDown = false;
  try {
    await Bun.write(out, "previous output");
    await expect(render({
      input, out, engine, renderer: "cpu", frames: 2, signal: controller.signal,
      plugins: [{
        name: "abort-at-second-frame",
        transformFrame({ outputFrame }) {
          if (outputFrame === 1) controller.abort(new Error("test cancellation"));
        },
        teardown() { tornDown = true; },
      }],
    })).rejects.toThrow("test cancellation");
    expect(await Bun.file(out).text()).toBe("previous output");
    expect(await readdir(dir)).toEqual(["protected.mp4"]);
    expect(tornDown).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("concurrent no-overwrite exports publish only one MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-no-overwrite-"));
  try {
    const out = join(dir, "output.mp4");
    const options = { input, out, engine, renderer: "cpu" as const, frames: 1, overwrite: false };
    const results = await Promise.allSettled([render(options), render(options)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await readdir(dir)).toEqual(["output.mp4"]);
    const previous = await Bun.file(out).arrayBuffer();
    await expect(render(options)).rejects.toThrow();
    expect(await Bun.file(out).arrayBuffer()).toEqual(previous);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("progress counts acknowledged frames and cancellation at the final acknowledgement preserves output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-progress-"));
  try {
    const out = join(dir, "output.mp4");
    await Bun.write(out, "previous output");
    const controller = new AbortController();
    const snapshots: number[][] = [];
    await expect(render({
      input, out, engine, renderer: "cpu", startFrame: 1, endFrame: 3, signal: controller.signal,
      onProgress(event) {
        snapshots.push([event.completedFrames, event.totalFrames, event.compositionFrame]);
        if (event.completedFrames === event.totalFrames) controller.abort(new Error("stop after final acknowledgement"));
      },
    })).rejects.toThrow("stop after final acknowledgement");
    expect(snapshots).toEqual([[1, 2, 1], [2, 2, 2]]);
    expect(await Bun.file(out).text()).toBe("previous output");
    expect(await readdir(dir)).toEqual(["output.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("render CLI no-overwrite creates a new MP4 and preserves an existing one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-no-overwrite-"));
  try {
    const out = join(dir, "output.mp4");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const command = [process.execPath, cli, "render", input, "--out", out,
      "--engine", engine!, "--renderer", "cpu", "--frames", "1", "--no-overwrite"];
    const first = Bun.spawnSync(command);
    if (first.exitCode !== 0) throw new Error(first.stderr.toString());
    expect(JSON.parse(first.stdout.toString()).probe.streams[0].nb_read_frames).toBe("1");
    const original = new Uint8Array(await Bun.file(out).arrayBuffer());
    const second = Bun.spawnSync(command);
    expect(second.exitCode).not.toBe(0);
    expect(second.stderr.toString()).toContain("Output already exists");
    expect(new Uint8Array(await Bun.file(out).arrayBuffer())).toEqual(original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!engine)("CLI progress emits acknowledgements on stderr and retains final JSON on stdout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cli-progress-"));
  try {
    const out = join(dir, "output.mp4");
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const command = [process.execPath, cli, "render", input, "--out", out,
      "--engine", engine!, "--renderer", "cpu", "--start", "1", "--end", "3"];
    const tracked = Bun.spawnSync([...command, "--progress"]);
    if (tracked.exitCode !== 0) throw new Error(tracked.stderr.toString());
    expect(JSON.parse(tracked.stdout.toString()).probe.streams[0].nb_read_frames).toBe("2");
    const prefix = "Rendrix progress ";
    const progress = tracked.stderr.toString().split("\n").filter(line => line.startsWith(prefix))
      .map(line => JSON.parse(line.slice(prefix.length)));
    expect(progress.map(event => [event.completedFrames, event.totalFrames, event.compositionFrame]))
      .toEqual([[1, 2, 1], [2, 2, 2]]);
    expect(progress.every(event => Number.isFinite(event.elapsedMs) && Number.isFinite(event.fps))).toBe(true);

    const untracked = Bun.spawnSync(command);
    if (untracked.exitCode !== 0) throw new Error(untracked.stderr.toString());
    expect(untracked.stderr.toString()).not.toContain(prefix);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
