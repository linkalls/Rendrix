import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreviewRefresh, startPreviewGeneration } from "../packages/rendrix/src/preview-refresh-worker.ts";

const request = async (url: URL) => (await fetch(url, { signal: AbortSignal.timeout(1000) })).text();

test("fresh generation loads imported edits and failed reload preserves the previous live endpoint", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-refresh-test-"));
  const entry = join(dir, "entry.ts"), dependency = join(dir, "dependency.ts");
  const session = createPreviewRefresh(signal => startPreviewGeneration(entry, [], signal, 5000));
  try {
    await writeFile(entry, `
import { value } from "./dependency.ts";
const app = Bun.serve({
  hostname: "127.0.0.1", port: 0, fetch() { return new Response(value); },
});
process.on("disconnect", () => { void app.stop(true); });
process.send({ rendrixPreviewReady: new URL(crypto.randomUUID() + "/", app.url).href });
`);
    await writeFile(dependency, 'export const value = "A";');
    const first = await session.rebuild();
    expect(await request(first.url)).toBe("A");
    expect(session.current).toBe(first);
    await writeFile(dependency, 'throw Error("broken"); export const value = "bad";');
    await expect(session.rebuild()).rejects.toThrow("exited before readiness");
    expect(session.current).toBe(first);
    expect(await request(first.url)).toBe("A");
    await writeFile(dependency, 'export const value = "B";');
    const pending = session.rebuild();
    expect(session.rebuild()).toBe(pending);
    const second = await pending;
    expect(session.current).toBe(second);
    expect(session.prior).toBe(first);
    expect(await request(second.url)).toBe("B");
    expect(await request(first.url)).toBe("A");
    await session.close();
    await expect(request(first.url)).rejects.toThrow();
    await expect(request(second.url)).rejects.toThrow();
  } finally {
    await session.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("refresh worker ignores invalid address and honors abort while starting", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-refresh-abort-"));
  try {
    const entry = join(dir, "entry.ts");
    await writeFile(entry, `
const timer = setInterval(() => {}, 1000);
process.on("disconnect", () => clearInterval(timer));
process.send({ rendrixPreviewReady: "http://127.0.0.1:1234/unknown-path" });
`);
    const stop = new AbortController();
    const result = startPreviewGeneration(entry, [], stop.signal, 5000);
    const error = new Error("user cancelled");
    stop.abort(error);
    await expect(result).rejects.toBe(error);
    await expect(startPreviewGeneration(entry, [], new AbortController().signal, 150))
      .rejects.toThrow("timed out");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
