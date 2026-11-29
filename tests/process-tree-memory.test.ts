import { expect, test } from "bun:test";
import { readProcessTreeRss, sampleProcessTreeMemory } from "../benchmarks/process-tree-memory";

test.skipIf(process.platform !== "linux")("samples live descendants, including grandchildren", async () => {
  const child = Bun.spawn([process.execPath, "-e", `
    const child = Bun.spawn([process.execPath, "-e", 'console.log("ready"); await Bun.sleep(30_000)'],
      { stdout: "pipe" });
    const reader = child.stdout.getReader();
    await reader.read();
    console.log(child.pid);
    await child.exited;
  `], { stdout: "pipe" });
  const reader = child.stdout.getReader();
  let grandchild: number | undefined;
  try {
    const { value } = await reader.read();
    grandchild = Number(new TextDecoder().decode(value).trim());
    if (!Number.isSafeInteger(grandchild) || grandchild < 1) throw new Error("Grandchild did not start");
    const grandchildRss = await readProcessTreeRss(grandchild);
    const childTreeRss = await readProcessTreeRss(child.pid);
    expect(grandchildRss).toBeGreaterThan(0);
    expect(childTreeRss).toBeGreaterThan(grandchildRss!);
    const finish = sampleProcessTreeMemory(child.pid);
    const report = await finish();
    expect(report.samples).toBeGreaterThan(0);
    expect(report.peak_rss_bytes).toBeGreaterThan(grandchildRss!);
  } finally {
    if (grandchild && grandchild > 0) process.kill(grandchild);
    await child.exited;
    reader.releaseLock();
  }
});
