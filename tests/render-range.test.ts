import { test, expect } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
