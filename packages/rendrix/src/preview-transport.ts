import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { makePreviewReplyReader } from "./preview-reply-reader.ts";

export function launchPreviewTransport(executable: string, args: string[], timeoutMs = 60_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("Invalid preview timeout");
  }
  const child = spawn(executable, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  const reader = makePreviewReplyReader(Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>);
  const exited = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code ?? -1));
  });
  // Observed independently for startup failures before the first awaited operation.
  void exited.catch(() => undefined);
  let pipeError: Error | undefined;
  child.stdin.on("error", error => { pipeError = error; });
  let aborted = false;
  const abort = () => {
    if (aborted) return;
    aborted = true;
    child.stdin.destroy();
    child.kill("SIGKILL");
    void reader.dispose().catch(() => undefined);
  };
  function bounded<T>(work: Promise<T>, description: string): Promise<T> {
    return new Promise<T>((resolve,reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Preview engine timed out waiting for ${description}`));
        abort();
      }, timeoutMs);
      void work.then(value => { clearTimeout(timer); resolve(value); }, error => {
        clearTimeout(timer); reject(error);
      });
    });
  }
  return {
    write(message: unknown) {
      if (aborted || child.stdin.destroyed) return Promise.reject(pipeError ?? new Error("Preview engine stdin is closed"));
      return bounded(new Promise<void>((resolve,reject) => {
        child.stdin.write(JSON.stringify(message) + "\n", (error?: Error | null) => error ? reject(error) : resolve());
      }), "write");
    },
    read() { return bounded(reader.read(), "reply"); },
    readBytes(length: number) { return bounded(reader.readBytes(length), "image bytes"); },
    async end() {
      if (pipeError) throw pipeError;
      await bounded(new Promise<void>(resolve => child.stdin.end(resolve)), "stdin close");
      if (pipeError) throw pipeError;
    },
    exit() { return bounded(exited, "process exit"); },
    abort,
  };
}
