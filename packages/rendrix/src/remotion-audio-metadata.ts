import { localProbePath } from "./remotion-local-asset";

function positiveSeconds(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/** Read an audio stream's duration without decoding PCM or opening a browser. */
export async function probeLocalAudioDuration(source: string, directory: string): Promise<number> {
  const local = await localProbePath(source, directory, "getAudioDurationInSeconds", "audio");
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file",
    "-format_whitelist", "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff",
    "-show_entries", "stream=codec_type,duration:format=duration", "-of", "json", "-i", local];
  let processHandle;
  try {
    processHandle = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
  } catch {
    throw new Error("getAudioDurationInSeconds could not start ffprobe; install FFmpeg or set RENDRIX_FFPROBE");
  }
  const [output, exit] = await Promise.all([new Response(processHandle.stdout).text(), processHandle.exited]);
  if (exit !== 0) throw new Error("getAudioDurationInSeconds could not probe audio (invalid file, unsupported container or timeout)");

  const { streams = [], format } = JSON.parse(output) as {
    streams?: { codec_type?: string; duration?: unknown }[];
    format?: { duration?: unknown };
  };
  const audio = streams.find(stream => stream.codec_type === "audio");
  if (!audio) throw new Error("getAudioDurationInSeconds found no audio stream");
  const duration = positiveSeconds(audio.duration) ??
    (streams.every(stream => stream.codec_type === "audio") ? positiveSeconds(format?.duration) : undefined);
  if (duration === undefined) throw new Error("getAudioDurationInSeconds could not determine the audio stream duration");
  return duration;
}
