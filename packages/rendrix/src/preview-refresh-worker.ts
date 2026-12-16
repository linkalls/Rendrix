import { waitForRenderOperation, within } from "./render-wait.ts";

export type PreviewGeneration = { url: URL; close(): Promise<void> };

function previewAddress(message: unknown): URL | undefined {
  if (!message || typeof message !== "object" || !("rendrixPreviewReady" in message) ||
      typeof message.rendrixPreviewReady !== "string") return undefined;
  // No arbitrary address, credentials, fragments, or path routing are accepted.
  const value = message.rendrixPreviewReady;
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/$/.test(value)) {
    return undefined;
  }
  try { return new URL(value); } catch { return undefined; }
}

/** Boot fresh trusted Bun project code, not the old process's module cache. */
export async function startPreviewGeneration(
  entry: string, args: readonly string[], signal: AbortSignal, timeoutMs = 120_000,
): Promise<PreviewGeneration> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid refresh startup timeout");
  }
  const ready = Promise.withResolvers<URL>();
  const child = Bun.spawn([process.execPath, entry, ...args], {
    stdin: "ignore", stdout: "ignore", stderr: "inherit",
    env: { ...process.env, RENDRIX_PREVIEW_REFRESH_WORKER: "1" },
    ipc(message: unknown) {
      const url = previewAddress(message);
      if (url) ready.resolve(url);
    },
  });
  let closing: Promise<void> | undefined;
  function close() {
    return closing ??= (async () => {
      if (child.exitCode !== null) return;
      // A well-behaved generation aborts its render and closes its server on
      // disconnect before this supervisor considers force-terminating it.
      try { child.disconnect(); } catch { /* Already disconnected. */ }
      if (await within(child.exited.then(() => true), 5000, () => false)) return;
      if (child.exitCode === null) child.kill("SIGKILL");
      if (!await within(child.exited.then(() => true), 5000, () => false)) {
        throw new Error("Preview generation did not stop");
      }
    })();
  }
  try {
    const url = await waitForRenderOperation(() => Promise.race([
      ready.promise,
      child.exited.then(code => { throw new Error("Preview generation exited before readiness (" + code + ")"); }),
    ]), timeoutMs, "refreshed preview", signal);
    signal.throwIfAborted();
    if (child.exitCode !== null) throw new Error("Ready preview generation already exited");
    return { url, close };
  } catch (error) {
    try { await close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Preview start and cleanup failed"); }
    throw error;
  }
}

export function createPreviewRefresh(build: (signal: AbortSignal) => Promise<PreviewGeneration>) {
  const stop = new AbortController();
  let latest: PreviewGeneration | undefined;
  let previous: PreviewGeneration | undefined;
  let pending: Promise<PreviewGeneration> | undefined;
  let closing: Promise<void> | undefined;
  async function run() {
    if (previous) {
      const retired = previous;
      await retired.close();
      previous = undefined;
    }
    stop.signal.throwIfAborted();
    const candidate = await build(stop.signal);
    if (stop.signal.aborted) {
      await candidate.close();
      throw stop.signal.reason;
    }
    // Publish only after readiness. Keep the previous endpoint alive until
    // the next attempt so in-flight reads are not routed to a different MP4.
    previous = latest;
    latest = candidate;
    return candidate;
  }
  return {
    get current() { return latest; },
    get prior() { return previous; },
    rebuild() {
      if (stop.signal.aborted) return Promise.reject(stop.signal.reason);
      return pending ??= run().finally(() => { pending = undefined; });
    },
    close() {
      return closing ??= (async () => {
        stop.abort();
        await pending?.catch(() => undefined);
        const live = [latest, previous];
        latest = previous = undefined;
        await Promise.all(live.map(generation => generation?.close()));
      })();
    },
  };
}
