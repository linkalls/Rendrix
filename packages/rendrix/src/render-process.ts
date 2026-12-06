import { readFile, readdir, rm } from "node:fs/promises";
import { extname } from "node:path";

const graceMs = 750;

function within<T>(work: Promise<T>, milliseconds: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => {
        try { resolve(onTimeout()); } catch (error) { reject(error); }
      }, milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function waitForRenderOperation<T>(
  work: () => Promise<T>, timeoutMs: number | undefined, description: string, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  let abort: (() => void) | undefined;
  const operation = work();
  const cancellable = signal ? Promise.race([operation, new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  })]) : operation;
  try {
    return await (timeoutMs === undefined ? cancellable : within(cancellable, timeoutMs, () => {
      throw new Error(`Render timed out waiting for ${description} after ${timeoutMs} ms`);
    }));
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
  }
}

type Worker = ReturnType<typeof Bun.spawn<"pipe", "pipe", "inherit">>;

async function stopLinuxGroupChildren(group: number): Promise<void> {
  // Some Linux kernels omit the per-thread children file. The worker has its
  // own process group, so /proc stat identifies its helpers across threads.
  for (const entry of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/.test(entry) || Number(entry) === group) continue;
    const stat = await readFile(`/proc/${entry}/stat`, "utf8").catch(() => "");
    const [state, , pgid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (state === "Z" || Number(pgid) !== group) continue;
    try { process.kill(Number(entry), "SIGKILL"); } catch { /* Group member exited first. */ }
  }
}

export async function stopRenderWorker(child: Worker, out: string, rawFrames?: string, separateAudioTo?: string, stillFormat?: string): Promise<void> {
  const exited = child.exited.then(() => true);
  if (!await within(exited, graceMs, () => false)) {
    if (process.platform === "linux") {
      // Give Rust an opportunity to reap a blocked FFmpeg child before killing the group.
      await stopLinuxGroupChildren(child.pid);
      await within(exited, graceMs, () => false);
    }
    if (process.platform === "win32" && child.exitCode === null) {
      const taskkill = Bun.spawn(["taskkill", "/PID", String(child.pid), "/T", "/F"],
        { stdout: "ignore", stderr: "ignore" });
      await within(taskkill.exited, graceMs, () => { taskkill.kill(); return -1; });
    }
    if (child.exitCode === null) {
      if (process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* Group already exited. */ }
      }
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    if (!await within(exited, graceMs, () => false)) throw new Error("Render worker could not be stopped");
  }

  const removeStage = (path: string, suffix: string) => {
    const stem = path.slice(0, path.length - extname(path).length);
    return rm(`${stem}.${child.pid}.partial.${suffix}`, { force: true });
  };
  if (stillFormat !== undefined) {
    await removeStage(out, stillFormat);
    return;
  }
  await Promise.all([
    ...["mp4", "mux.mp4", "webm", "mux.webm", "mov", "mux.mov", "gif", "pcm", "wav", "audio"].map(suffix => removeStage(out, suffix)),
    ...(rawFrames ? [removeStage(rawFrames, "rgba")] : []),
    ...(separateAudioTo ? ["sidecar.wav", "sidecar.audio"].map(suffix => removeStage(separateAudioTo, suffix)) : []),
  ]);
}
