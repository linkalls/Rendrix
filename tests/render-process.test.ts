import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRenderWorker } from "../packages/rendrix/src/render-process.ts";

function spawnFixtureWorker() {
  return Bun.spawn([process.execPath, "-e", ""], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
}

test("aborted worker cleanup leaves final outputs and other workers' files alone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stage-cleanup-"));
  try {
    const worker = spawnFixtureWorker();
    await worker.exited;
    const out = join(dir, "clip.mp4"), raw = join(dir, "raw.rgba"), audio = join(dir, "sound.wav");
    const kept = [out, raw, audio, join(dir, `clip.${worker.pid + 1}.partial.mp4`)];
    const owned = [join(dir, `clip.${worker.pid}.partial.mp4`),
      join(dir, `clip.${worker.pid}.partial.mux.mp4`), join(dir, `raw.${worker.pid}.partial.rgba`),
      join(dir, `sound.${worker.pid}.partial.sidecar.wav`)];
    for (const file of [...kept, ...owned]) await Bun.write(file, file);
    await stopRenderWorker(worker, out, raw, audio);
    await stopRenderWorker(worker, out, raw, audio); // Already-absent stages are harmless.
    expect((await readdir(dir)).sort()).toEqual(kept.map(file => file.slice(dir.length + 1)).sort());
    for (const file of kept) expect(await readFile(file, "utf8")).toBe(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cleanup does not delete a directory and still removes the other stages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stage-directory-"));
  try {
    const worker = spawnFixtureWorker();
    await worker.exited;
    const mistaken = join(dir, `clip.${worker.pid}.partial.mp4`);
    const file = join(dir, `clip.${worker.pid}.partial.mux.mp4`);
    await mkdir(mistaken);
    await Bun.write(join(mistaken, "keep.txt"), "not a staging file");
    await Bun.write(file, "staged video");
    await expect(stopRenderWorker(worker, join(dir, "clip.mp4"))).rejects.toThrow();
    expect(await readdir(dir)).toEqual([mistaken.slice(dir.length + 1)]);
    expect(await readFile(join(mistaken, "keep.txt"), "utf8")).toBe("not a staging file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32")("Windows cleanup retries a real temporarily locked stage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stage-lock-"));
  try {
    const worker = spawnFixtureWorker();
    await worker.exited;
    const stage = join(dir, `clip.${worker.pid}.partial.mp4`);
    await Bun.write(stage, "staged video");
    const locker = Bun.spawn(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `
      $file = [IO.File]::Open($env:RENDRIX_TEST_STAGE, 'Open', 'Read', 'Read')
      try {
        [Console]::WriteLine('ready')
        [Console]::Out.Flush()
        $null = [Console]::ReadLine()
      } finally { $file.Dispose() }
    `], { env: { ...process.env, RENDRIX_TEST_STAGE: stage },
      stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    try {
      const reader = locker.stdout.getReader();
      try {
        let reply = "";
        while (!reply.includes("\n")) {
          const { value, done } = await reader.read();
          if (done) throw new Error("Lock fixture exited without acquiring its file handle");
          reply += new TextDecoder().decode(value);
        }
        expect(reply.trim()).toBe("ready");
      } finally { reader.releaseLock(); }
      // Check that this is a real Windows sharing violation, not a timer-only test.
      await expect(unlink(stage)).rejects.toThrow();
      const release = setTimeout(() => {
        try { void Promise.resolve(locker.stdin.end()).catch(() => undefined); }
        catch { /* The fixture process already exited. */ }
      }, 125);
      try {
        await stopRenderWorker(worker, join(dir, "clip.mp4"));
        expect(await readdir(dir)).toEqual([]);
      } finally { clearTimeout(release); }
    } finally {
      if (locker.exitCode === null) locker.kill();
      await locker.exited;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 10_000);


test.skipIf(process.platform !== "win32")("Windows cancellation removes a stage that appears during native teardown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stage-late-"));
  try {
    const worker = spawnFixtureWorker();
    await worker.exited;
    const out = join(dir, "clip.mp4");
    const lateStage = join(dir, `clip.${worker.pid}.partial.mp4`);
    const otherStage = join(dir, `clip.${worker.pid + 1}.partial.mp4`);
    await Bun.write(out, "previous output");
    await Bun.write(otherStage, "other worker");
    const cleanup = stopRenderWorker(worker, out);
    // Model a late file open by an encoder whose parent already exited.
    // The old single sweep declares success before this file exists.
    await Bun.sleep(35);
    await Bun.write(lateStage, "late worker stage");
    await cleanup;
    expect(await Bun.file(lateStage).exists()).toBe(false);
    expect(await readFile(out, "utf8")).toBe("previous output");
    expect(await readFile(otherStage, "utf8")).toBe("other worker");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
}, 10_000);
