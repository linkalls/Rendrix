export function within<T>(work: Promise<T>, milliseconds: number, onTimeout: () => T): Promise<T> {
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
