import type { StillFormat } from "./render";

export type PreviewConfig = {
  width: number;
  height: number;
  fps: number;
  duration_in_frames: number;
  scale?: number;
  binary_images?: true;
};
export type PreviewSeek = { frame: number; out: string };
type Reply = Record<string, unknown>;
type PreviewTransport = {
  write(message: unknown): Promise<void>;
  read(): Promise<Reply>;
  readBytes(length: number): Promise<Buffer>;
  end(): Promise<void>;
  exit(): Promise<number>;
  abort(): void;
};
type PayloadSeek = { frame: number; out: string | null };
type PrepareSeek = (target: PayloadSeek) => Promise<{ html: string; out: string | null }>;
type FileResult<Format extends StillFormat> = { frame: number; format: Format; out: string };
type BufferResult<Format extends StillFormat> = { frame: number; format: Format; buffer: Buffer };

export async function withPreviewProtocol<T, Format extends StillFormat>(
  transport: PreviewTransport,
  config: PreviewConfig,
  format: Format,
  prepare: PrepareSeek,
  use: (session: {
    readonly durationInFrames: number;
    readonly fps: number;
    readonly buffered: boolean;
    seek(input: PreviewSeek): Promise<FileResult<Format>>;
    seekBuffer(frame: number): Promise<BufferResult<Format>>;
  }) => Promise<T>,
  signal?: AbortSignal,
  allowFileFallback = false,
): Promise<T> {
  let open = false;
  let buffered = false;
  let pending: Promise<FileResult<Format> | BufferResult<Format>> | undefined;
  let nextId = 1;
  let failed = false;
  const cancel = () => {
    open = false;
    transport.abort();
  };
  function seekTarget(input: PreviewSeek): Promise<FileResult<Format>>;
  function seekTarget(input: { frame: number; out: null }): Promise<BufferResult<Format>>;
  function seekTarget(input: PayloadSeek) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!open || failed) return Promise.reject(new Error("Preview session is closed"));
    if (pending) return Promise.reject(new Error("Preview seek is already pending"));
    const { frame, out: requestedOut } = input;
    if ((requestedOut === null) !== buffered) {
      return Promise.reject(new Error("Preview seek does not match the selected image mode"));
    }
    if (!Number.isSafeInteger(frame) || frame < 0 || frame >= config.duration_in_frames) {
      return Promise.reject(new Error("Preview frame must be between 0 and durationInFrames - 1"));
    }
    // Let preparation finish locally (e.g. stat checks) before counting a wire request.
    const seek = (async () => {
      const { html, out } = await prepare({ frame, out: requestedOut });
      signal?.throwIfAborted();
      if (!open || failed) throw new Error("Preview session is closed");
      const id = nextId++;
      try {
        await transport.write({ id, frame, html, out });
        const reply = await transport.read();
        signal?.throwIfAborted();
        if (reply.id !== id) throw new Error("Mismatched preview seek acknowledgement");
        if (reply.complete === false && typeof reply.error === "string") {
          return { error: reply.error } as const;
        }
        if (reply.complete !== true || reply.frame !== frame || reply.format !== format) {
          throw new Error("Invalid preview seek acknowledgement");
        }
        if (out === null) {
          if (typeof reply.byte_length !== "number") throw new Error("Missing preview image byte length");
          const buffer = await transport.readBytes(reply.byte_length);
          signal?.throwIfAborted();
          return { frame, format, buffer };
        }
        return { frame, format, out };
      } catch (error) {
        failed = true;
        transport.abort();
        throw signal?.aborted ? signal.reason : error;
      }
    })().then(result => {
      if ("error" in result) throw new Error(result.error);
      return result;
    });
    const tracked = seek.finally(() => { pending = undefined; });
    pending = tracked;
    // Observe the rejection even if a buggy callback ignores the returned Promise.
    // Awaiting it still propagates the original error to an ordinary caller.
    void tracked.catch(() => undefined);
    return tracked;
  }
  const session = Object.freeze({
    durationInFrames: config.duration_in_frames,
    fps: config.fps,
    get buffered() { return buffered; },
    seek: (input: PreviewSeek) => seekTarget(input),
    seekBuffer: (frame: number) => seekTarget({ frame, out: null }),
  });

  signal?.addEventListener("abort", cancel, { once: true });
  try {
    signal?.throwIfAborted();
    await transport.write(config);
    const ready = await transport.read();
    signal?.throwIfAborted();
    if (ready.ready !== true || ready.width !== config.width * (config.scale ?? 1) ||
      ready.height !== config.height * (config.scale ?? 1)) {
      throw new Error("Invalid preview ready acknowledgement");
    }
    buffered = config.binary_images === true && ready.binary_images === true;
    if (config.binary_images && !buffered && !allowFileFallback) {
      throw new Error("Preview engine does not support buffered images; rebuild or update rendrix-engine");
    }
    open = true;
    const result = await use(session);
    open = false;
    signal?.throwIfAborted();
    if (pending) {
      // An unawaited seek must not outlive the callback or its temporary bundle.
      transport.abort();
      await pending.catch(() => undefined);
      throw new Error("Preview callback returned while a seek was pending");
    }
    if (failed) throw new Error("Preview session failed");
    await transport.end();
    const closed = await transport.read();
    if (closed.closed !== true || await transport.exit() !== 0) throw new Error("Preview engine did not close cleanly");
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    open = false;
    transport.abort();
    if (pending) await pending.catch(() => undefined);
    await transport.exit().catch(() => undefined);
    throw signal?.aborted ? signal.reason : error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
