/** Reads one newline-terminated reply at a time from the trusted local engine. */
export function makePreviewReplyReader(
  output: ReadableStream<Uint8Array>,
  maxLine = 16_384,
) {
  if (!Number.isSafeInteger(maxLine) || maxLine < 1) throw new Error("Invalid preview reply limit");
  const reader = output.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const line = new Uint8Array(maxLine);
  let chunk: Uint8Array = new Uint8Array();
  let at = 0;
  let active = false;
  let disposed = false;

  async function read(): Promise<Record<string, unknown>> {
    if (disposed) throw new Error("Preview reply reader is closed");
    if (active) throw new Error("Preview reply is already pending");
    active = true;
    let used = 0;
    try {
      while (true) {
        if (at === chunk.length) {
          const next = await reader.read();
          if (next.done) throw new Error(used ? "Truncated preview reply" : "Preview engine closed stdout");
          chunk = next.value;
          at = 0;
        }
        const end = chunk.indexOf(10, at);
        const stop = end === -1 ? chunk.length : end;
        if (used + stop - at > maxLine) throw new Error("Preview reply exceeds size limit");
        line.set(chunk.subarray(at, stop), used);
        used += stop - at;
        at = stop;
        if (end === -1) continue;
        at++;
        if (used > 0 && line[used - 1] === 13) used--;
        let value: unknown;
        try { value = JSON.parse(decoder.decode(line.subarray(0, used))); }
        catch { throw new Error("Malformed preview reply"); }
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          throw new Error("Invalid preview reply object");
        }
        return value as Record<string, unknown>;
      }
    } catch (error) {
      disposed = true;
      // The scope owns process termination; this just releases its side of stdout.
      void reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      active = false;
    }
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    await reader.cancel();
  }

  return { read, dispose };
}
