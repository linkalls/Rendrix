import { readFile, readdir } from "node:fs/promises";

export async function readProcessTreeRss(root: number): Promise<number | null> {
  const entries = await readdir("/proc").catch(() => []);
  const processes = await Promise.all(entries.filter(entry => /^\d+$/.test(entry)).map(async entry => {
    // Processes can exit between enumeration and the individual reads.
    const status = await readFile(`/proc/${entry}/status`, "utf8").catch(() => "");
    const parent = /^PPid:\s+(\d+)$/m.exec(status);
    const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status);
    return parent ? { pid: Number(entry), parent: Number(parent[1]), bytes: rss ? Number(rss[1]) * 1024 : 0 } : null;
  }));
  const byParent = new Map<number, number[]>();
  const bytes = new Map<number, number>();
  for (const child of processes) {
    if (!child) continue;
    bytes.set(child.pid, child.bytes);
    const siblings = byParent.get(child.parent) ?? [];
    siblings.push(child.pid);
    byParent.set(child.parent, siblings);
  }
  if (!bytes.has(root)) return null;
  const pending = new Set([root]);
  let total = 0;
  // Set iteration visits newly added children and guards against stale PID cycles.
  for (const pid of pending) {
    total += bytes.get(pid) ?? 0;
    for (const child of byParent.get(pid) ?? []) pending.add(child);
  }
  return total;
}

/** Sample instantaneous aggregate RSS during one measured render. */
export function sampleProcessTreeMemory(root = process.pid, intervalMs = 100) {
  let peak: number | null = null;
  let samples = 0;
  let active: Promise<void> | undefined;
  function sample() {
    active ??= readProcessTreeRss(root).then(rss => {
      if (rss !== null) {
        peak = Math.max(peak ?? 0, rss);
        samples++;
      }
    }).finally(() => { active = undefined; });
  }
  const timer = process.platform === "linux" ? setInterval(sample, intervalMs) : undefined;
  if (timer) {
    timer.unref();
    sample();
  }
  return async () => {
    clearInterval(timer);
    await active;
    return { peak_rss_bytes: peak, samples, interval_ms: intervalMs };
  };
}
