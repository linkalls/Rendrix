import { expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, renderStill } from "rendrix/render";

const engine = process.env.RENDRIX_ENGINE;

test.skipIf(!engine || process.platform !== "linux")("a stalled ffprobe is reaped and staged output is removed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-timeout-"));
  const probe = join(dir, "ffprobe");
  const pidFile = join(dir, "probe.pid");
  const out = join(dir, "previous.mp4");
  const raw = join(dir, "previous.rgba");
  const ffprobe = Bun.which("ffprobe")!;
  const previousProbe = process.env.RENDRIX_FFPROBE;
  try {
    await Bun.write(probe, `#!/bin/sh
if [ "$1" = "-version" ]; then exec "${ffprobe}" "$@"; fi
printf '%s %s\\n' "$PPID" "$$" > "${pidFile}"
exec sleep 90
`);
    await chmod(probe, 0o755);
    await Bun.write(out, "previous video");
    await Bun.write(raw, "previous RGBA");
    process.env.RENDRIX_FFPROBE = probe;
    const started = performance.now();
    await expect(render({
      input: "tests/fixture.tsx", out, rawFrames: raw, renderer: "cpu", engine, frames: 1, timeoutMs: 2_000,
    })).rejects.toThrow("timed out waiting for MP4 finalization");
    expect(performance.now() - started).toBeLessThan(7000);
    const pids = (await Bun.file(pidFile).text()).trim().split(/\s+/).map(Number);
    expect(pids).toHaveLength(2);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
    expect(await Bun.file(out).text()).toBe("previous video");
    expect(await Bun.file(raw).text()).toBe("previous RGBA");
    expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
  } finally {
    if (previousProbe === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = previousProbe;
    await rm(dir, { recursive: true, force: true });
  }
}, 12_000);

test.skipIf(process.platform !== "linux")("abort interrupts a pending acknowledgement and removes the forced worker's staging file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-forced-"));
  const worker = join(dir, "worker");
  const out = join(dir, "previous.mp4");
  const pidFile = join(dir, "worker.pid");
  const controller = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    await Bun.write(worker, `#!/bin/sh
read -r configuration
printf '%s\\n' staged > "${dir}/previous.$$.partial.mp4"
printf '%s\\n' "$$" > "${pidFile}"
exec sleep 90
`);
    await chmod(worker, 0o755);
    await Bun.write(out, "previous video");
    timer = setInterval(() => {
      void Bun.file(pidFile).exists().then(exists => {
        if (exists) controller.abort(new Error("cancel while waiting for engine"));
      });
    }, 20);
    await expect(render({
      input: "tests/fixture.tsx", out, engine: worker, renderer: "cpu",
      timeoutMs: 5_000, signal: controller.signal,
    })).rejects.toThrow("cancel while waiting for engine");
    const pid = Number((await Bun.file(pidFile).text()).trim());
    expect(() => process.kill(pid, 0)).toThrow();
    expect(await Bun.file(out).text()).toBe("previous video");
    expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
  } finally {
    clearInterval(timer);
    await rm(dir, { recursive: true, force: true });
  }
}, 12_000);

test.skipIf(!engine || process.platform !== "linux")("a timed-out WebM export preserves the previous output and leaves no staged file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webm-timeout-"));
  const probe = join(dir, "ffprobe");
  const out = join(dir, "previous.webm");
  const ffprobe = Bun.which("ffprobe")!;
  const previousProbe = process.env.RENDRIX_FFPROBE;
  try {
    await Bun.write(probe, `#!/bin/sh
if [ "$1" = "-version" ]; then exec "${ffprobe}" "$@"; fi
exec sleep 90
`);
    await chmod(probe, 0o755);
    await Bun.write(out, "previous video");
    process.env.RENDRIX_FFPROBE = probe;
    await expect(render({ input: "tests/fixture.tsx", out, renderer: "cpu", engine, frames: 1, timeoutMs: 2_000 }))
      .rejects.toThrow("timed out waiting for WebM finalization");
    expect(await Bun.file(out).text()).toBe("previous video");
    expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
  } finally {
    if (previousProbe === undefined) delete process.env.RENDRIX_FFPROBE;
    else process.env.RENDRIX_FFPROBE = previousProbe;
    await rm(dir, { recursive: true, force: true });
  }
}, 12_000);

for (const cancel of [false, true]) {
  test.skipIf(process.platform !== "linux")(
    `a ${cancel ? "cancelled" : "timed-out"} still reaps its worker and preserves the existing image`, async () => {
      const dir = await mkdtemp(join(tmpdir(), "rendrix-still-timeout-"));
      const worker = join(dir, "worker");
      const out = join(dir, "previous.jpg");
      const pidFile = join(dir, "worker.pid");
      const abort = new AbortController();
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        await Bun.write(worker, `#!/bin/sh
[ "$1" = "still" ] || exit 2
read -r request
printf 'staged' > "${dir}/previous.$$.partial.jpeg"
printf '%s\\n' "$$" > "${pidFile}"
exec sleep 90
`);
        await chmod(worker, 0o755);
        await Bun.write(out, "previous image");
        if (cancel) {
          timer = setInterval(() => {
            void Bun.file(pidFile).exists().then(exists => {
              if (exists) abort.abort(new Error("cancel still while engine is pending"));
            });
          }, 20);
        }
        await expect(renderStill({
          input: "tests/fixture.tsx", out, imageFormat: "jpeg", engine: worker,
          renderer: "cpu", timeoutMs: cancel ? 5000 : 500, signal: abort.signal,
        })).rejects.toThrow(cancel ? "cancel still while engine is pending" : "timed out waiting for still engine completion");
        const pid = Number((await Bun.file(pidFile).text()).trim());
        expect(pid).toBeGreaterThan(1);
        expect(() => process.kill(pid, 0)).toThrow();
        expect(await Bun.file(out).text()).toBe("previous image");
        expect((await readdir(dir)).filter(name => name.includes(".partial."))).toEqual([]);
      } finally {
        clearInterval(timer);
        await rm(dir, { recursive: true, force: true });
      }
    }, 8000,
  );
}

test("an invalid still timeout or pre-aborted request is refused before scene loading", async () => {
  const base = { input: "does-not-exist.tsx", out: "unused.png" };
  for (const timeoutMs of [0, NaN, Infinity, -1, 2_147_483_648]) {
    await expect(renderStill({ ...base, timeoutMs })).rejects.toThrow("Invalid still timeoutMs");
  }
  await expect(renderStill({
    ...base, signal: AbortSignal.abort(new Error("already cancelled")),
  })).rejects.toThrow("already cancelled");
});
