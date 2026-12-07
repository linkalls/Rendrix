import { localProbePath } from "./remotion-local-asset";

type VideoStream = {
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  side_data_list?: { rotation?: number }[];
};
type Metadata = { width: number; height: number; durationInSeconds: number; aspectRatio: number };

/** Read the container playback duration and first ordinary video track, without network I/O. */
export async function probeLocalVideoMetadata(source: string, directory: string): Promise<Metadata> {
  const local = await localProbePath(source, directory, "getVideoMetadata", "video");
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
    "-select_streams", "V:0", "-show_entries", "stream=width,height,sample_aspect_ratio:stream_side_data=rotation:format=duration",
    "-of", "json", "-i", local];
  let processHandle;
  try {
    processHandle = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
  } catch {
    throw new Error("getVideoMetadata could not start ffprobe; install FFmpeg or set RENDRIX_FFPROBE");
  }
  const [output, exit] = await Promise.all([new Response(processHandle.stdout).text(), processHandle.exited]);
  if (exit !== 0) throw new Error("getVideoMetadata could not probe the video (invalid file, unsupported container or timeout)");
  const { streams, format } = JSON.parse(output) as {
    streams?: VideoStream[];
    format?: { duration?: string };
  };
  const video = streams?.[0];
  const width = video?.width ?? 0;
  const height = video?.height ?? 0;
  if (!video || !Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new Error("getVideoMetadata found no video track with positive dimensions");
  }
  // Do not return coded dimensions where the browser's intrinsic display dimensions may differ.
  if (video.side_data_list?.some(({ rotation }) => rotation !== undefined && rotation % 360 !== 0) ||
      (video.sample_aspect_ratio && !["1:1", "0:1", "N/A"].includes(video.sample_aspect_ratio))) {
    throw new Error("getVideoMetadata does not support rotated or non-square-pixel video");
  }
  const durationInSeconds = Number(format?.duration);
  if (!Number.isFinite(durationInSeconds) || durationInSeconds <= 0) {
    throw new Error("getVideoMetadata could not determine a positive video duration");
  }
  return { width, height, durationInSeconds, aspectRatio: width / height };
}
