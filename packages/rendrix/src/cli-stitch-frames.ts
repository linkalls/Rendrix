import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readCaptionManifest } from "./cli-audio-tools";
import { isStitchFps, isStitchPixelFormat, resolveStitchChapters, resolveStitchFrames, stitchFramesToVideo, type StitchFramesOptions } from "./stitch-frames";

export const stitchFramesUsage =
  "Usage: rendrix stitch-frames MANIFEST.json --out OUTPUT.mp4 [--pixel-format yuv420p|yuv422p|yuv444p] [--background-color #RRGGBB] [--respect-jpeg-orientation] [--audio-wav MIX.wav] [--captions FILE --embed-captions jpn | --caption-manifest TRACKS.json] [--timeout-ms N] [--force]";

const maxManifestBytes = 16 * 1024 * 1024;
const manifestKeys = new Set(["frames", "chapters", "width", "height", "fps", "imageFormat", "pixelFormat", "backgroundColor", "crf"]);

async function readManifest(path: string): Promise<Pick<StitchFramesOptions, "frames" | "chapters" | "width" | "height" | "fps" | "imageFormat" | "pixelFormat" | "crf" | "backgroundColor"> & { frameCount: number }> {
  if (path.includes("://") || path.includes("\0") || extname(path).toLowerCase() !== ".json") {
    throw new Error("stitch-frames expects a local .json manifest");
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let data: unknown;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxManifestBytes) {
      throw new Error("The stitch manifest must be a regular file, from 1 byte to 16 MiB");
    }
    const bytes = Buffer.allocUnsafe(stat.size);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) throw new Error("The stitch manifest changed while it was being read");
      size += bytesRead;
    }
    if ((await file.stat()).size !== stat.size) throw new Error("The stitch manifest changed while it was being read");
    try {
      data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new Error("The stitch manifest is not valid UTF-8 JSON");
    }
  } finally {
    await file.close();
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON object for the stitch manifest");
  for (const key of Object.keys(data)) {
    if (!manifestKeys.has(key)) throw new Error(`Unsupported stitch manifest key: ${key}`);
  }
  const m = data as Record<string, unknown>;
  if (typeof m.width !== "number" || typeof m.height !== "number" || !isStitchFps(m.fps)) {
    throw new Error("The stitch manifest needs numeric width and height and a supported fps (integer or exact NTSC string)");
  }
  if (m.imageFormat !== undefined && m.imageFormat !== "png" && m.imageFormat !== "jpeg" && m.imageFormat !== "webp") {
    throw new Error("The stitch manifest imageFormat must be png, jpeg or webp");
  }
  if (m.backgroundColor !== undefined && typeof m.backgroundColor !== "string") {
    throw new Error("The stitch manifest backgroundColor must be an opaque #RRGGBB color");
  }
  if (m.crf !== undefined && typeof m.crf !== "number") throw new Error("The stitch manifest crf must be a number");
  if (m.pixelFormat !== undefined && !isStitchPixelFormat(m.pixelFormat)) {
    throw new Error("The stitch manifest pixelFormat must be yuv420p, yuv422p or yuv444p");
  }
  const { inputs: frames, frameCount } = resolveStitchFrames(m.frames, dirname(resolve(path)));
  const chapters = resolveStitchChapters(m.chapters, frameCount);
  return { frames, chapters, frameCount, width: m.width, height: m.height, fps: m.fps,
    imageFormat: m.imageFormat, pixelFormat: m.pixelFormat, backgroundColor: m.backgroundColor, crf: m.crf };
}

export async function stitchFramesCli(args: string[]) {
  const { positionals, values, tokens } = parseArgs({
    args, strict: true, allowPositionals: true, tokens: true,
    options: {
      out: { type: "string" }, output: { type: "string" }, "audio-wav": { type: "string" },
      "pixel-format": { type: "string" }, "background-color": { type: "string" }, captions: { type: "string" }, "embed-captions": { type: "string" }, "caption-manifest": { type: "string" },
      "respect-jpeg-orientation": { type: "boolean" }, "timeout-ms": { type: "string" }, force: { type: "boolean" },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`Pass --${token.name} only once`);
    seen.add(token.name);
  }
  if (values.out !== undefined && values.output !== undefined) throw new Error("Specify only one of --out and --output");
  const out = values.out ?? values.output;
  if (positionals.length !== 1 || !out) throw new Error(stitchFramesUsage);
  const timeoutFlag = values["timeout-ms"];
  if (timeoutFlag !== undefined && !/^\d+$/.test(timeoutFlag)) throw new Error("--timeout-ms requires a positive integer");
  const pixelFormat = values["pixel-format"];
  if (pixelFormat !== undefined && !isStitchPixelFormat(pixelFormat)) {
    throw new Error("--pixel-format must be yuv420p, yuv422p or yuv444p for stitch-frames");
  }
  const file = values.captions, language = values["embed-captions"];
  const captionManifest = values["caption-manifest"];
  if (captionManifest !== undefined && (file !== undefined || language !== undefined)) {
    throw new Error("Choose either --caption-manifest or --captions with --embed-captions");
  }
  if ((file === undefined) !== (language === undefined)) throw new Error("Use --captions and --embed-captions together");
  const captionTrack = file === undefined ? undefined : { file, language: language! };
  const { frameCount, ...options } = await readManifest(positionals[0]!);
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("stitch-frames cancelled"));
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const captionTracks = captionManifest === undefined ? undefined : (await readCaptionManifest(captionManifest, out, controller.signal))
      .map(({ captionsFile, language = "und" }) => ({ file: captionsFile, language }));
    await stitchFramesToVideo({ ...options, pixelFormat: pixelFormat ?? options.pixelFormat,
      backgroundColor: values["background-color"] ?? options.backgroundColor,
      outputLocation: out, respectJpegOrientation: values["respect-jpeg-orientation"], audioWav: values["audio-wav"], captionTrack, captionTracks, force: values.force,
      timeoutMs: timeoutFlag === undefined ? undefined : Number(timeoutFlag), signal: controller.signal });
    console.log(JSON.stringify({ outputLocation: resolve(out), frameCount, fps: options.fps }));
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
