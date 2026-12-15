import { isAbsolute, resolve } from "node:path";
import { waitForRenderOperation } from "./render-wait";

export function localAudioPath(value: unknown, name: string, operation: string) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("://") || value.includes("\0") ||
      value.startsWith("//") || value.startsWith("\\\\")) {
    throw new TypeError(`${operation} requires an absolute local ${name} path`);
  }
  return resolve(value);
}

// Shared local WAV inputs for the three MP4 editing helpers, independent of their output clock.
export const narrationWavRates = "16, 22.05, 24, 32, 44.1, 48 or 96 kHz";
const narrationWavSampleRates = new Set(["16000", "22050", "24000", "32000", "44100", "48000", "96000"]);
export function isNarrationWavRate(rate: unknown): boolean {
  return narrationWavSampleRates.has(String(rate));
}

export function isNarrationWavCodec(codec: unknown): boolean {
  return codec === "pcm_s16le" || codec === "pcm_s24le";
}

export const textOutput = (stdout: ReadableStream<Uint8Array>) => new Response(stdout).text();
const opusEofDiagnostic = /^\[opus @ 0x[\da-f]+\] Error parsing Opus packet header\.$/iu;

export async function runAudioCommand<T>(binary: string, args: string[], description: string, timeoutMs: number, signal: AbortSignal | undefined,
  output: (stdout: ReadableStream<Uint8Array>) => Promise<T>, allowOpusEof = false) {
  signal?.throwIfAborted();
  let child: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
  try {
    child = Bun.spawn([binary, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  } catch (cause) {
    throw new Error(`Could not launch ${binary}; install FFmpeg and FFprobe or set RENDRIX_FFMPEG and RENDRIX_FFPROBE`, { cause });
  }
  const done = Promise.all([child.exited, output(child.stdout), new Response(child.stderr).text()]);
  try {
    const [code, stdout, stderr] = await waitForRenderOperation(() => done, timeoutMs, description, signal);
    const diagnostic = stderr.trim();
    const opusEof = allowOpusEof && opusEofDiagnostic.test(diagnostic);
    if (code !== 0 || (diagnostic && !opusEof)) throw new Error(`${description} failed: ${diagnostic || code}`);
    return { stdout, opusEof };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
    await done.catch(() => undefined);
  }
}

