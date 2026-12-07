import { open } from "node:fs/promises";
import { declaredSvgDimensions } from "./remotion-svg-dimensions";
import { localProbePath } from "./remotion-local-asset";

const svgReadLimit = 1024 * 1024;
/** Choose only single-image demuxers; never interpret the path as a sequence. */
async function imageMetadataInput(path: string): Promise<string | { width: number; height: number }> {
  const handle = await open(path, "r");
  const head = Buffer.alloc(12);
  try {
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    if (bytesRead >= 8 && head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png_pipe";
    if (bytesRead >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255) return "jpeg_pipe";
    if (bytesRead >= 12 && head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP") return "webp_pipe";
    const first = head.toString("utf8", 0, bytesRead).trimStart();
    if (first.startsWith("<") || /\.svg$/i.test(path)) {
      const metadata = await handle.stat();
      if (metadata.size > svgReadLimit) throw new Error("getImageDimensions SVG metadata input exceeds 1 MiB");
      const data = Buffer.alloc(metadata.size);
      let offset = 0;
      while (offset < data.length) {
        const chunk = await handle.read(data, offset, data.length - offset, offset);
        if (chunk.bytesRead === 0) throw new Error("getImageDimensions SVG changed during metadata read");
        offset += chunk.bytesRead;
      }
      if ((await handle.stat()).size !== metadata.size) throw new Error("getImageDimensions SVG changed during metadata read");
      const dimensions = declaredSvgDimensions(new TextDecoder("utf-8", { fatal: true }).decode(data));
      if (dimensions) return dimensions;
    }
  } finally {
    await handle.close();
  }
  throw new Error("getImageDimensions supports local PNG, JPEG, still WebP and explicitly sized SVG images");
}

export async function probeLocalImageDimensions(source: string, directory: string): Promise<{ width: number; height: number }> {
  const local = await localProbePath(source, directory, "getImageDimensions", "image");
  const demuxer = await imageMetadataInput(local);
  if (typeof demuxer !== "string") return demuxer;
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
