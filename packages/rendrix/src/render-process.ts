import { readFile, readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { within } from "./render-wait.ts";

const graceMs = 750;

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

const windowsDeleteRetryMs = [25, 50, 100, 200, 400] as const;
const windowsStageSettleMs = 125;

// A Windows file can be delete-pending: unlink or path lookup may report it
// absent while its name still appears in its directory. Verify that exact
// name before returning cleanup success; never delete any sibling by pattern.
async function removeWorkerStage(path: string): Promise<void> {
  const windows = process.platform === "win32";
  for (let retry = 0; ; retry++) {
    try {
      try {
        await unlink(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!windows) return;
      const siblings = await readdir(dirname(path)).catch((error): string[] => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      if (!siblings.includes(basename(path))) return;
      throw Object.assign(new Error(`Render staging file is still visible: ${path}`), { code: "EBUSY" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const delay = windowsDeleteRetryMs[retry];
      if (!windows || delay === undefined || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) throw error;
      await Bun.sleep(delay);
    }
  }
}

export async function stopRenderWorker(child: Worker, out: string | null, rawFrames?: string, separateAudioTo?: string, stillFormat?: string, chapterStage = false): Promise<void> {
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

  if (out === null) return;
  const stage = (path: string, suffix: string) => {
    const stem = path.slice(0, path.length - extname(path).length);
    return `${stem}.${child.pid}.partial.${suffix}`;
  };
  const paths = stillFormat !== undefined ? [stage(out, stillFormat)] : [
    ...["mp4", "mux.mp4", "ts", "mkv", "mux.mkv", "webm", "mux.webm", "mov", "mux.mov", "gif", "pcm", "wav", "audio"].map(suffix => stage(out, suffix)),
    ...(chapterStage ? [stage(out, "ffmeta")] : []),
    ...(rawFrames ? [stage(rawFrames, "rgba")] : []),
    ...(separateAudioTo ? ["sidecar.wav", "sidecar.audio"].map(suffix => stage(separateAudioTo, suffix)) : []),
  ];
  const cleanup = async () => {
    const results = await Promise.allSettled(paths.map(removeWorkerStage));
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Could not remove render staging files");
  };
  await cleanup();
  if (process.platform === "win32") {
    // Worker exit and a single absent directory entry are not enough to
    // prove native encoder teardown is visible to the filesystem. Sweep the
    // same exact names once more after a bounded settling window. This only
    // affects cancelled or failed renders, never the success path.
    await Bun.sleep(windowsStageSettleMs);
    await cleanup();
  }
}
