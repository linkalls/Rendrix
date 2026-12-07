import { open } from "node:fs/promises";
import { localProbePath } from "./remotion-local-asset";

/** Choose only single-image demuxers; never interpret the path as a sequence. */
async function imageDemuxer(path: string) {
  const handle = await open(path, "r");
  const head = Buffer.alloc(12);
  try {
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (bytesRead >= 8 && head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png_pipe";
    if (bytesRead >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255) return "jpeg_pipe";
    if (bytesRead >= 12 && head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP") return "webp_pipe";
  } finally {
    await handle.close();
  }
  throw new Error("getImageDimensions supports local PNG, JPEG and still WebP images");
}

export async function probeLocalImageDimensions(source: string, directory: string): Promise<{ width: number; height: number }> {
  const local = await localProbePath(source, directory, "getImageDimensions", "image");
  const demuxer = await imageDemuxer(local);
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file", "-f", demuxer,
    "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", "-i", local];
  let processHandle;
  try {
    processHandle = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
  } catch {
    throw new Error("getImageDimensions could not start ffprobe; install FFmpeg or set RENDRIX_FFPROBE");
  }
  const [output, exit] = await Promise.all([new Response(processHandle.stdout).text(), processHandle.exited]);
  if (exit !== 0) throw new Error("getImageDimensions could not probe the image (invalid image or timeout)");
  const dimensions = (JSON.parse(output) as { streams?: { width: number; height: number }[] }).streams?.[0];
  if (!dimensions || !Number.isSafeInteger(dimensions.width) || dimensions.width <= 0 ||
      !Number.isSafeInteger(dimensions.height) || dimensions.height <= 0) {
    throw new Error("getImageDimensions could not determine positive image dimensions");
  }
  return { width: dimensions.width, height: dimensions.height };
}
