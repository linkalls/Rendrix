import { localProbePath } from "./remotion-local-asset";

type VideoStream = {
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  tags?: { rotate?: string };
  side_data_list?: { rotation?: number; displaymatrix?: string }[];
};
type Metadata = { width: number; height: number; durationInSeconds: number; aspectRatio: number };

const matrices = new Map<string, boolean>([
  ["65536 0 0 0 65536 0 0 0 1073741824", false],
  ["0 -65536 0 65536 0 0 0 0 1073741824", true],
  ["-65536 0 0 0 -65536 0 0 0 1073741824", false],
  ["0 65536 0 -65536 0 0 0 0 1073741824", true],
]);

function swapDisplayDimensions(video: VideoStream): boolean {
  if (video.tags?.rotate !== undefined && video.tags.rotate !== "0") {
    throw new Error("getVideoMetadata does not support legacy video rotation tags; normalize the clip first");
  }
  const orientations = video.side_data_list?.filter(data =>
    data.displaymatrix !== undefined || data.rotation !== undefined) ?? [];
  if (orientations.length === 0) return false;
  const matrix = orientations[0]?.displaymatrix?.trim().split("\n").map(row =>
    row.slice(row.indexOf(":") + 1).trim()).join(" ").replace(/\s+/g, " ");
  const swap = matrix === undefined ? undefined : matrices.get(matrix);
  if (orientations.length !== 1 || swap === undefined) {
    throw new Error("getVideoMetadata does not support this video display matrix; normalize the clip first");
  }
  return swap;
}

/** Read the container playback duration and first ordinary video track, without network I/O. */
export async function probeLocalVideoMetadata(source: string, directory: string): Promise<Metadata> {
  const local = await localProbePath(source, directory, "getVideoMetadata", "video");
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
    "-select_streams", "V:0", "-show_entries", "stream=width,height,sample_aspect_ratio:stream_tags=rotate:stream_side_data=rotation,displaymatrix:format=duration",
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
  let width = video?.width ?? 0;
  let height = video?.height ?? 0;
  if (!video || !Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new Error("getVideoMetadata found no video track with positive dimensions");
  }
  if (video.sample_aspect_ratio && !["1:1", "0:1", "N/A"].includes(video.sample_aspect_ratio)) {
    throw new Error("getVideoMetadata does not support non-square-pixel video");
  }
  if (swapDisplayDimensions(video)) [width, height] = [height, width];
  const durationInSeconds = Number(format?.duration);
  if (!Number.isFinite(durationInSeconds) || durationInSeconds <= 0) {
    throw new Error("getVideoMetadata could not determine a positive video duration");
  }
  return { width, height, durationInSeconds, aspectRatio: width / height };
}
