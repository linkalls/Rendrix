import { runAudioCommand, textOutput } from "./audio-command";

type ExpectedBatchMp4 = Readonly<{
  out: string;
  codec: string;
  frames: number;
  fps: number;
  dimensions: Readonly<{ width: number; height: number }> | null;
  muted?: true;
}>;

function positiveRatio(input: unknown): [bigint, bigint] | undefined {
  if (typeof input !== "string" || !/^[1-9]\d{0,15}\/[1-9]\d{0,15}$/u.test(input)) return;
  const [numerator, denominator] = input.split("/");
  return [BigInt(numerator!), BigInt(denominator!)];
}

/** Count actual packets, not the frame count claimed by the container header. */
export async function verifyBatchMp4(expected: ExpectedBatchMp4, timeoutMs: number, signal?: AbortSignal) {
  const codec = expected.codec === "h265" ? "hevc"
    : expected.codec === "h264" || expected.codec === "av1" ? expected.codec : undefined;
  if (!codec || !expected.dimensions) {
    throw new Error("Verified resume only supports existing H.264, H.265 and AV1 MP4 outputs");
  }
  const { stdout } = await runAudioCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-max_streams", "16",
    "-count_packets", "-show_entries",
    "stream=codec_type,codec_name,width,height,avg_frame_rate,time_base,start_pts,duration_ts,nb_read_packets",
    "-of", "json", expected.out,
  ], "Existing MP4 packet check", timeoutMs, signal, textOutput);
  const { streams } = JSON.parse(stdout) as { streams: Record<string, unknown>[] };
  const videos = streams.filter(stream => stream.codec_type === "video");
  const video = videos[0];
  if (videos.length !== 1 || video?.codec_name !== codec) {
    throw new Error(`Expected exactly one ${codec} video stream`);
  }
  const { width, height } = expected.dimensions;
  if (video.width !== width || video.height !== height) {
    throw new Error(`Expected ${width}×${height} video, found ${String(video.width)}×${String(video.height)}`);
  }
  if (Number(video.nb_read_packets) !== expected.frames) {
    throw new Error(`Expected ${expected.frames} video packets, found ${video.nb_read_packets ?? 0}`);
  }
  const rate = positiveRatio(video.avg_frame_rate), base = positiveRatio(video.time_base);
  const fps = BigInt(expected.fps);
  if (!rate || rate[0] !== fps * rate[1]) throw new Error(`Expected ${expected.fps} fps, found ${String(video.avg_frame_rate)}`);
  const ticks = video.duration_ts;
  if (video.start_pts !== 0 || !base || typeof ticks !== "number" || !Number.isSafeInteger(ticks) || ticks <= 0 ||
      BigInt(ticks) * base[0] * fps !== BigInt(expected.frames) * base[1]) {
    throw new Error("Video start or duration does not match the selected frames");
  }
  if (expected.muted && streams.some(s => s.codec_type === "audio")) {
    throw new Error("Expected a muted video, found an audio stream");
  }
}
