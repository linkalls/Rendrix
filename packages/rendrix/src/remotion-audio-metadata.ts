import { extname } from "node:path";
import { readFlacClock } from "./remotion-flac-clock";
import { localProbePath } from "./remotion-local-asset";
import { readWavPcmClock } from "./remotion-wav-clock";

function positiveSeconds(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Read an audio stream's duration without decoding PCM or opening a browser. */
export async function probeLocalAudioDuration(source: string, directory: string): Promise<number> {
  const local = await localProbePath(source, directory, "getAudioDurationInSeconds", "audio");
  const pcm = extname(local).toLowerCase() === ".flac"
    ? process.env.RENDRIX_DIRECT_FLAC_DURATION === "0" ? undefined : readFlacClock(local)
    : readWavPcmClock(local, "duration");
  if (pcm) {
    // Keep FFprobe JSON's six-decimal precision. Leave exact half-microsecond
    // cases to FFprobe: the old duration can round either way after its
    // conversion to floating point (depending on the tick and rate).
    const rate = BigInt(pcm.rate);
    const doubledMicros = BigInt(pcm.samples) * 2_000_000n;
    if (doubledMicros % (2n * rate) !== rate)
      return Number((doubledMicros + rate) / (2n * rate)) / 1_000_000;
  }
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file",
    "-format_whitelist", "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff,mpegts",
    "-show_entries", "stream=codec_type,duration,start_time:format=format_name,duration", "-of", "json", "-i", local];
  let processHandle;
  try {
    processHandle = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
  } catch {
    throw new Error("getAudioDurationInSeconds could not start ffprobe; install FFmpeg or set RENDRIX_FFPROBE");
  }
  const [output, exit] = await Promise.all([new Response(processHandle.stdout).text(), processHandle.exited]);
  if (exit !== 0) throw new Error("getAudioDurationInSeconds could not probe audio (invalid file, unsupported container or timeout)");

  const { streams = [], format } = JSON.parse(output) as {
    streams?: { codec_type?: string; duration?: unknown; start_time?: unknown }[];
    format?: { duration?: unknown; format_name?: string };
  };
  const audio = streams.find(stream => stream.codec_type === "audio");
  if (!audio) throw new Error("getAudioDurationInSeconds found no audio stream");
  const trackDuration = positiveSeconds(audio.duration);
  if (trackDuration !== undefined) return trackDuration;

  // A multiplex duration can describe a different track. Even with only
  // one track, a positive start can make it an endpoint instead of a length.
  // Transport streams in particular must supply the selected stream clock.
  if (streams.length === 1 && positiveSeconds(audio.start_time) === undefined && format?.format_name !== "mpegts") {
    const containerDuration = positiveSeconds(format?.duration);
    if (containerDuration !== undefined) return containerDuration;
  }
  throw new Error("getAudioDurationInSeconds could not determine the audio stream duration; use a single zero-start WAV/FLAC or provide the duration explicitly");
}
