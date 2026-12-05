export type PreviewSnapshot<T> =
  | { status: "idle"; requested: null; displayed: null }
  | { status: "loading"; requested: number; displayed: { frame: number; value: T } | null }
  | { status: "ready"; requested: number; displayed: { frame: number; value: T } }
  | { status: "error"; requested: number; displayed: { frame: number; value: T } | null; error: unknown }
  | { status: "closed"; requested: null; displayed: null };

export type PreviewOutcome<T> =
  | { status: "ready"; frame: number; value: T }
  | { status: "error"; frame: number; error: unknown }
  | { status: "superseded" | "closed" };

type Task<T> = {
  frame: number;
  fulfill: (outcome: PreviewOutcome<T>) => void;
  stale: boolean;
  promise: Promise<PreviewOutcome<T>>;
  signal: AbortController;
};

/** Headless Player state. At most one engine load and one queued scrub target. */
export function createPreviewController<T>(
  durationInFrames: number,
  load: (frame: number, signal: AbortSignal) => Promise<T>,
  discard?: (value: T) => void,
) {
  if (!Number.isSafeInteger(durationInFrames) || durationInFrames < 1) {
    throw new Error("Preview duration must be a positive integer");
  }
  let state: PreviewSnapshot<T> = { status: "idle", requested: null, displayed: null };
  const subscribers = new Set<() => void>();
  let active: Task<T> | undefined;
  let queued: Task<T> | undefined;
  let execution: Promise<void> | undefined;
  let closed = false;

  const publish = (next: PreviewSnapshot<T>) => {
    state = next;
    // Iterate a copy to allow listeners to unsubscribe or request another frame.
    for (const notify of [...subscribers]) {
      if (state !== next) break;
      if (!subscribers.has(notify)) continue;
      try { notify(); } catch { /* One UI subscriber must not block the engine. */ }
    }
  };

  const consume = () => {
    if (closed || active || !queued) return;
    const task = queued;
    queued = undefined;
    active = task;
    execution = Promise.resolve().then(async () => {
      if (closed || task.stale) return;
      try {
        const value = await load(task.frame, task.signal.signal);
        if (closed || task.stale) {
          // A load may finish even after cancellation. The renderer never
          // receives ownership, so close resources on this path too.
          try { discard?.(value); } catch { /* Cleanup must not interrupt scrubbing. */ }
          return;
        }
        task.fulfill({ status: "ready", frame: task.frame, value });
        publish({ status: "ready", requested: task.frame, displayed: { frame: task.frame, value } });
      } catch (error) {
        if (closed || task.stale) return;
        task.fulfill({ status: "error", frame: task.frame, error });
        publish({ status: "error", requested: task.frame, displayed: state.displayed, error });
      }
    }).finally(() => {
      active = undefined;
      execution = undefined;
      consume();
    });
  };

  function request(frame: number): Promise<PreviewOutcome<T>> {
    if (closed) return Promise.resolve({ status: "closed" });
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= durationInFrames) {
      return Promise.reject(new RangeError("Preview frame is outside its composition"));
    }
    if (queued?.frame === frame) return queued.promise;
    if (!queued && active?.frame === frame && !active.stale) return active.promise;
    if (active && !active.stale) {
      active.stale = true;
      active.fulfill({ status: "superseded" });
    }
    if (queued) queued.fulfill({ status: "superseded" });
    let fulfill!: (result: PreviewOutcome<T>) => void;
    const promise = new Promise<PreviewOutcome<T>>(resolve => { fulfill = resolve; });
    queued = { frame, fulfill, promise, stale: false, signal: new AbortController() };
    publish({ status: "loading", requested: frame, displayed: state.displayed });
    consume();
    return promise;
  }

  return Object.freeze({
    request,
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      if (closed) return () => {};
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    dispose(): Promise<void> {
      if (!closed) {
        closed = true;
        if (active) active.fulfill({ status: "closed" });
        if (queued) queued.fulfill({ status: "closed" });
        queued = undefined;
        publish({ status: "closed", requested: null, displayed: null });
        subscribers.clear();
        active?.signal.abort();
      }
      // Rendering backends may finish an in-flight seek after cancellation.
      // Await this before releasing a scoped engine or its temporary files.
      return execution ?? Promise.resolve();
    },
  });
}
