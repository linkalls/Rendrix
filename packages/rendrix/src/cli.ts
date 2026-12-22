#!/usr/bin/env bun
import { readFile, stat } from "node:fs/promises";
import { parseArgs, parseEnv } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startPreviewGeneration } from "./preview-refresh-worker";
import { withPreviewRefreshSite } from "./preview-refresh-site";
import { combineChunks } from "./combine-chunks";
import { readBatchNarrationManifest } from "./batch-narration";
import { readBatchCompositionCaptions } from "./render-mp4-captions";
import { readChapterArray, readChapters } from "./cli-chapters";
import { stitchFramesCli, stitchFramesUsage } from "./cli-stitch-frames";
import { readAudioTracks } from "./cli-audio-tracks";
import { addAudioCli, addAudioUsage, addCaptionsCli, addCaptionsUsage, removeAudioCli, removeAudioUsage, removeCaptionsCli, removeCaptionsUsage, defaultAudioCli, defaultAudioUsage, defaultCaptionCli, defaultCaptionUsage, extractAudioCli, extractAudioUsage, extractCaptionsCli, extractCaptionsUsage, extractChaptersCli, extractChaptersUsage, readCaptionManifest, readPreviewCaptionManifest, replaceAudioCli, replaceAudioUsage, setChaptersCli, setChaptersUsage, silentPartsCli, silentPartsUsage } from "./cli-audio-tools";
import { withCliArtifactDirectory } from "./cli-artifacts";
import type { OnArtifact } from "./artifact";
import { audioFormatForOutput, isProResPixelFormat, isGifOutput, isMkvOutput, isMovOutput, isMp4Output, isTsOutput, isWebmOutput, getCompositions, listCompositions, mergeBatchCompositionProps, planBatch, proResSettings, render, renderBatch, renderFrames, renderStill, renderStillWithDefaultOutput, renderWithDefaultOutput, resolveBatchCompositionProps, resolveBatchCompositionRanges, resolveBatchSourceChapters, resolveEngine, validateMediaImageFormat, type AvcChromaFormat, type Av1Preset, type ColorSpace, type Encoder, type ProResPixelFormat, type ProResProfile, type BatchCompositionRanges, type BatchCompositionChapters, type BatchCompositionProps, type BatchSkippedExport, type RenderBatchOptions, type RenderOptions, type RenderProgress, type StillFormat, type VideoAudioCodec, type X264Preset, type X265Preset } from "./render";
import { withMp4Review, withPreviewServer } from "./player";
import type { Renderer, VideoConfig } from "./index";
import { propsObject } from "./compositions";
import { maxCaptionBytes, readCaptionFile } from "./preview-captions";
import { isExactNtscFps } from "./frame-timebase";
import { retimeCaptions, writeCutSrt } from "./retime-captions";
import { writePlainWebVtt } from "./webvtt-text";
import { retimeChapters } from "./retime-chapters";
import type { TimedMp4Chapter } from "./mp4-chapters";

function reportExportPhase(phase: "finalizing" | "complete") {
  // Keep the frame records parseable by existing clients of --progress.
  console.error(`Rendrix status ${JSON.stringify({ phase })}`);
}
function reportFrameProgress(event: RenderProgress, containerExport = false) {
  console.error(`Rendrix progress ${JSON.stringify(event)}`);
  if (containerExport && event.completedFrames === event.totalFrames) reportExportPhase("finalizing");
}
function printExportResult(result: unknown, progress?: boolean) {
  const json = JSON.stringify(result, null, 2);
  if (progress) reportExportPhase("complete");
  console.log(json);
}

async function readInputProps(value: string | undefined) {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // Preserve inline JSON behavior. Otherwise treat the argument as a local file.
    const info = await stat(value).catch(() => undefined);
    if (!info?.isFile()) {
      throw new Error("--props expects a JSON object or a path to a readable JSON file");
    }
    const contents = await readFile(value, "utf8").catch(() => {
      throw new Error("Could not read the --props file");
    });
    try {
      parsed = JSON.parse(contents.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("The --props file does not contain valid JSON");
    }
  }
  return propsObject(parsed, "inputProps");
}

async function loadCliEnvironment(path: string) {
  const maxBytes = 1024 * 1024;
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile() || file.size > maxBytes) {
    throw new Error("--env-file requires a readable local dotenv file no larger than 1 MiB");
  }
  let parsed: ReturnType<typeof parseEnv>;
  try {
    const data = await readFile(path);
    if (data.byteLength > maxBytes) throw new Error("File grew beyond the size limit");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (text.includes("\0")) throw new Error("NUL is not valid dotenv text");
    parsed = parseEnv(text);
  } catch {
    throw new Error("Could not load --env-file as UTF-8 dotenv text");
  }
  // The CLI and its explicitly trusted scene run in the same Bun process.
  // Do not print the file's contents or add its values to the command output.
  for (const [name, value] of Object.entries(parsed)) {
    if (value !== undefined) process.env[name] = value;
  }
}

function cliFrameRange({ frames, start, end }: { frames?: string; start?: string; end?: string }) {
  const number = (value: string) => {
    const parsed = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
      throw new Error("Frame range options require nonnegative safe integers");
    }
    return parsed;
  };
  const range = frames?.match(/^(\d+)-(\d*)$/);
  if (range) {
    if (start !== undefined || end !== undefined) {
      throw new Error("Do not combine --frames START-END with --start or --end");
    }
    const startFrame = number(range[1]!);
    if (range[2] === "") return { startFrame };
    const lastFrame = number(range[2]!);
    if (lastFrame < startFrame || !Number.isSafeInteger(lastFrame + 1)) {
      throw new Error("--frames START-END requires an inclusive end at or after the start");
    }
    return { startFrame, endFrame: lastFrame + 1 };
  }
  if (frames?.includes(",") || (frames?.includes("-") && !/^-\d+$/.test(frames))) {
    throw new Error("--frames expects a count, one contiguous range, or only ranges such as 0-9,20-29");
  }
  if (frames !== undefined && end !== undefined) throw new Error("Choose either --frames or --end");
  return {
    startFrame: start === undefined ? undefined : number(start),
    endFrame: end === undefined ? undefined : number(end),
    frames: frames === undefined ? undefined : number(frames),
  };
}

function sequenceRanges(value: string | undefined, start?: string, end?: string) {
  if (value === undefined) return cliFrameRange({ start, end });
  if (start !== undefined || end !== undefined) throw new Error("Do not combine a frame range list with --start or --end");
  const frameRanges = value.split(",").map(part => {
    const match = /^(\d+)(?:-(\d*))?$/.exec(part);
    if (!match) throw new Error("Sequence --frames expects frame numbers or inclusive ranges, such as 0,30-59,90-");
    return {
      startFrame: Number(match[1]),
      endFrame: match[2] === "" ? undefined : Number(match[2] ?? match[1]) + 1,
    };
  });
  return { frameRanges };
}

function videoRangeSelection(values: { frames?: string; start?: string; end?: string }) {
  return /^\d+-\d*(?:,\d+-\d*)+$/.test(values.frames ?? "")
    ? sequenceRanges(values.frames, values.start, values.end)
    : cliFrameRange(values);
}

function cliDestination(positionals: string[], values: { composition?: string; out?: string; output?: string }, allowComposition = true, allowImplicitDestination = false) {
  const [, , first, second] = positionals;
  const named = [values.out, values.output].filter(value => value !== undefined);
  // Bare IDs in scoped single-file commands have no file extension. A path
  // with an extension, or an explicit output flag, remains unambiguous.
  const bareId = allowImplicitDestination && values.composition === undefined &&
    first !== undefined && /^[A-Za-z0-9-]+$/.test(first);
  const positionalComposition = allowComposition && (second !== undefined || (first !== undefined && named.length === 1) || bareId);
  if (positionalComposition && values.composition !== undefined) {
    throw new Error("Specify the composition ID only once, either as an argument or with --composition");
  }
  const outputs = [positionalComposition ? second : first, ...named].filter(value => value !== undefined);
  if (outputs.length > 1) throw new Error("Specify the output only once, either as an argument, --out or --output");
  return { composition: positionalComposition ? first : values.composition, out: outputs[0] };
}

const configFlags = { width: "width", height: "height", fps: "fps", duration: "durationInFrames" } as const;
function cliConfigOverrides(values: Partial<Record<keyof typeof configFlags, string>>, command: string | undefined, resolved?: boolean) {
  const overrides: Partial<VideoConfig> = {};
  for (const flag of Object.keys(configFlags) as (keyof typeof configFlags)[]) {
    const value = values[flag];
    if (value === undefined) continue;
    if (command === "compositions" && !resolved) {
      throw new Error("--" + flag + " needs compositions --resolved");
    }
    if (!["render", "render-batch", "still", "render-frames", "preview", "compositions"].includes(command ?? "")) {
      throw new Error("--" + flag + " is only supported by rendrix render, render-batch, still, render-frames, preview, and compositions --resolved");
    }
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
      throw new Error("--" + flag + " requires a positive integer");
    }
    overrides[configFlags[flag]] = number;
  }
  return overrides;
}

const usages = {
  "compositions": "Usage: rendrix compositions INPUT [--resolved [--composition ID [--props-manifest PATH]] [--width N] [--height N] [--fps N] [--duration N]] [--props JSON|PATH] [--metadata-timeout-ms N] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]",
  "preview": "Usage: rendrix preview INPUT [COMPOSITION] [--frame N] [--frames START-END|START-|0-29,120-149 | --cuts PATH] [--scale N] [--width N] [--height N] [--fps N] [--duration N] [--audio [--refreshable]] [--save-mp4 PATH.mp4] [--embed-captions jpn] [--loop] [--captions FILE.srt|FILE.vtt | --caption-manifest TRACKS.json [--caption-track N]] [--chapters CHAPTERS.json | --source-chapters CHAPTERS.json | --chapter-manifest PATH] [--audio-wav PATH | --audio-tracks PATH | --narration-manifest PATH] [--timeout-ms N] [--metadata-timeout-ms N] [--composition ID] [--props JSON|PATH] [--props-manifest PATH] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]",
  "sequence": "Usage: rendrix render INPUT [COMPOSITION] [DIR | --out DIR | --output DIR] [--sequence] [--no-overwrite] [--frames 0,30-59,90-] [--every-nth-frame N] [--image-format jpeg|png|webp] [--image-sequence-pattern NAME] [--jpeg-quality 0..100] [--scale N] [--transparent] [--artifacts-dir NEW_DIR] [--width N] [--height N] [--fps N] [--duration N] [--progress] [--renderer auto|cpu|gpu|hybrid] [--engine PATH] [--font PATH] [--timeout-ms N] [--metadata-timeout-ms N] [--composition ID] [--props JSON|PATH] [--props-manifest PATH] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]. Video-only flags are not supported in image sequence mode.",
  "render-batch": "Usage: rendrix render-batch INPUT --out-dir DIR [--artifacts-dir NEW_DIR] [--dry-run] [--concurrency 1|2] [--skip-existing [--verify-existing [--verify-decode]]] [--revision LABEL] [--composition ID ...] [--frames N|START-END|START-|0-29,120-149 | --cuts PATH] [--chapter-manifest PATH] [--caption-manifest PATH] [--narration-manifest PATH] [--muted | --enforce-audio-track] [--audio-bitrate RATE] [--sample-rate 44100|48000] [--renderer auto|cpu|gpu|hybrid] [--reuse-static-frames] [--codec h264|h264-mkv|h264-ts|h265|av1|vp8|vp9|prores|gif|wav|mp3|aac] [--pixel-format yuv420p|yuv422p|yuv444p|yuv420p10le] [--crf N | --video-bitrate RATE] [--x264-preset PRESET] [--av1-preset quality|balanced|draft] [--props JSON|PATH] [--props-manifest FILE] [--width N] [--height N] [--fps N] [--duration N] [--scale N] [--font PATH ...] [--engine PATH] [--total-timeout-ms N] [--timeout-ms N] [--metadata-timeout-ms N] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH] [--progress]",
  "render-frames": "Usage: rendrix render-frames INPUT [COMPOSITION] [DIR | --out DIR | --output DIR] [--no-overwrite] [--timeout-ms N] [--metadata-timeout-ms N] [--frames N|START-END|START-|0,30-59,90-] [--image-sequence-pattern NAME] [--every-nth-frame N] [--width N] [--height N] [--fps N] [--duration N] [--image-format png|jpeg|webp] [--jpeg-quality 0..100] [--scale N] [--transparent] [--artifacts-dir NEW_DIR] [--progress] [--renderer auto|cpu|gpu|hybrid] [--engine PATH] [--font PATH] [--composition ID] [--props JSON|PATH] [--props-manifest PATH] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]",
  "still": "Usage: rendrix still INPUT [COMPOSITION] [FILE | --out FILE | --output FILE] [--frame N] [--artifacts-dir NEW_DIR] [--width N] [--height N] [--fps N] [--duration N] [--timeout-ms N] [--metadata-timeout-ms N] [--overwrite=false | --no-overwrite] [--image-format png|jpeg|webp] [--jpeg-quality 0..100] [--scale N] [--transparent] [--renderer auto|cpu|gpu|hybrid] [--font PATH] [--composition ID] [--props JSON|PATH] [--props-manifest PATH] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]",
  "render": "Usage: rendrix render INPUT [COMPOSITION] [FILE | --out FILE | --output FILE] [--codec wav|mp3|aac|gif|vp8|vp9|prores|h264|h264-mkv|h264-ts|h265|av1] [--prores-profile PROFILE] [--prores-bits-per-macroblock N] [--number-of-gif-loops N] [--every-nth-frame N] [--image-format png|none] [--transparent | --pixel-format FORMAT] [--renderer auto|cpu|gpu|hybrid] [--reuse-static-frames] [--encoder auto|libx264|h264_amf|h264_nvenc|h264_qsv|libvpx|libvpx-vp9|prores_ks|libx265|libaom-av1] [--font PATH] [--stills DIR] [--width N] [--height N] [--scale N] [--fps N] [--duration N] [--start N] [--end N | --frames N] or [--frames START-END|START-|0-9,20-29 | --cuts PATH] [--timeout-ms N] [--metadata-timeout-ms N] [--overwrite=false | --no-overwrite] [--progress] [--muted] [--enforce-audio-track] [--separate-audio-to AUDIO_FILE] [--artifacts-dir NEW_DIR] [--crf N | --video-bitrate RATE] [--metadata KEY=VALUE ...] [--chapters CHAPTERS.json | --source-chapters CHAPTERS.json | --chapter-manifest PATH] [--captions FILE --embed-captions jpn | --caption-manifest TRACKS.json] [--gop FRAMES] [--max-rate RATE --buffer-size SIZE] [--x264-preset PRESET] [--x265-preset PRESET] [--av1-preset quality|balanced|draft] [--color-space default|bt601|bt709] [--audio-wav PATH | --audio-tracks PATH | --narration-manifest PATH] [--audio-bitrate RATE] [--sample-rate 44100|48000] [--audio-codec aac|mp3|opus|pcm-16] [--composition ID] [--props JSON|PATH] [--props-manifest PATH] [--env-file PATH] [--remotion-entry] [--public-dir PATH] [--asset-map PATH]",
  "stitch-frames": stitchFramesUsage,
  "combine-chunks": "Usage: rendrix combine-chunks --out OUTPUT.mp4 [--codec h264|h265|av1] --fps N --frames-per-chunk N --duration N [--frames START-END|START-] [--audio-wav MIX.wav [--sample-rate 44100|48000]] [--chapters CHAPTERS.json | --source-chapters CHAPTERS.json] [--caption-manifest TRACKS.json] [--timeout-ms N] [--force] -- CHUNK.mp4 [CHUNK.mp4 ...]",
  "extract-audio": extractAudioUsage,
  "review-mp4": "Usage: rendrix review-mp4 INPUT.mp4 [--captions INPUT.srt|INPUT.vtt | [--embedded-captions] [--caption-track N | --caption-language TAG]] [--embedded-chapters] [--start-time SECONDS | --chapter N]",
  "replace-audio": replaceAudioUsage,
  "add-audio": addAudioUsage,
  "add-captions": addCaptionsUsage,
  "remove-audio": removeAudioUsage,
  "remove-captions": removeCaptionsUsage,
  "set-default-caption": defaultCaptionUsage,
  "set-default-audio": defaultAudioUsage,
  "set-chapters": setChaptersUsage,
  "extract-chapters": extractChaptersUsage,
  "extract-captions": extractCaptionsUsage,
  "cut-chapters": "Usage: rendrix cut-chapters CHAPTERS.json --fps N|30000/1001 --duration N --frames N|START-END|START-|0-29,120-149",
  "cut-captions": "Usage: rendrix cut-captions INPUT.srt|INPUT.vtt --fps N|30000/1001 --duration N --frames N|START-END|START-|0-29,120-149 [--format srt|vtt|json]",
  "silent-parts": silentPartsUsage,
  "doctor": "Usage: rendrix doctor [--engine PATH]",
  "check-compatibility": "Usage: rendrix check-compatibility INPUT [--follow-local [--source-root DIR]] [--env-file PATH] [--asset-map PATH] [--public-dir PATH]",
} as const;

const commands = {
  render: "Export video, GIF or audio (use --sequence for still frames)",
  "render-batch": "Export several compositions sequentially from one entry",
  still: "Render one source frame to an image",
  "render-frames": "Export selected source frames as individual images",
  preview: "Open a local preview of a composition",
  compositions: "List compositions and inspect effective render settings",
  "check-compatibility": "Scan a project before migrating from Remotion",
  "stitch-frames": "Encode an ordered local image manifest to MP4",
  "combine-chunks": "Join compatible H.264, H.265 or AV1 MP4 chunks",
  "extract-audio": "Copy a local audio track without transcoding",
  "review-mp4": "Review a saved MP4 without rerendering",
  "replace-audio": "Replace an MP4 soundtrack without re-encoding video",
  "add-audio": "Append a full-length selectable AAC-LC track without re-encoding",
  "add-captions": "Add selectable MP4 captions without re-encoding picture or audio",
  "set-default-caption": "Choose which embedded MP4 subtitle track is marked default",
  "set-default-audio": "Choose which embedded MP4 audio track is marked default",
  "remove-audio": "Remove selectable audio tracks without re-encoding",
  "remove-captions": "Remove selectable MP4 captions without re-encoding picture or audio",
  "set-chapters": "Replace or remove MP4 chapters without re-encoding",
  "extract-captions": "List or extract an existing MP4 subtitle track",
  "cut-chapters": "Retime existing MP4 chapter starts for a contiguous or spliced video export",
  "cut-captions": "Retime local captions for a contiguous or spliced video export",
  "extract-chapters": "Print an existing MP4’s editable chapter manifest as JSON",
  "silent-parts": "Print silent and audible audio intervals as JSON",
  doctor: "Check the native render engine",
} as const;

const generalHelp = [
  "Usage: rendrix COMMAND [options]",
  "",
  "Commands:",
  ...Object.entries(commands).map(([name, description]) => "  " + name.padEnd(23) + description),
  "",
  "Use rendrix COMMAND --help for command options.",
  "Examples:",
  "  bun run rendrix render examples/intro.tsx --renderer cpu --out out/intro.mp4",
  "  bun run rendrix render-frames examples/intro.tsx --out out/frames --frames 0,30-35",
  "  bun run rendrix compositions examples/intro.tsx --resolved",
].join("\n");

function isHelpFlag(arg: string | undefined) {
  return arg === "--help" || arg === "-h";
}

function printCliHelp(args: string[]) {
  if (args.length === 0) return false;
  const [command, target] = args;
  if (args.length === 1 && (isHelpFlag(command) || command === "help")) {
    console.log(generalHelp);
    return true;
  }
  const delimiter = args.indexOf("--");
  const flags = args.slice(1, delimiter === -1 ? undefined : delimiter);
  if (command !== "help" && !flags.some(isHelpFlag)) return false;
  if (command === "help" && args.length !== 2) throw new Error("Usage: rendrix help [COMMAND]");
  const name = command === "help" ? target! : command!;
  if (!Object.hasOwn(commands, name)) {
    throw new Error("Unknown Rendrix command: " + name + "\n" + generalHelp);
  }
  const commandName = name as keyof typeof commands;
  const isSequence = commandName === "render" && flags.includes("--sequence");
  const usage = usages[isSequence ? "sequence" : commandName];
  // Break at whole option groups; do not split an option from its arguments.
  const lines: string[] = [];
  for (const group of usage.split(/(?<=\]) (?=\[)/)) {
    const previous = lines.at(-1);
    if (previous && previous.length + 1 + group.length <= 100) lines[lines.length - 1] = previous + " " + group;
    else lines.push((lines.length ? "  " : "") + group);
  }
  console.log([isSequence ? "Export selected source frames as individual images" : commands[commandName], "", ...lines,
    ...(commandName === "render" && !isSequence ? ["", "For images: rendrix render --sequence --help"] : []),
  ].join("\n"));
  return true;
}

async function combineChunksCli(args: string[]) {
  const { positionals, values, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { out: { type: "string" }, output: { type: "string" }, fps: { type: "string" }, codec: { type: "string" },
      "frames-per-chunk": { type: "string" }, duration: { type: "string" }, frames: { type: "string" },
      "audio-wav": { type: "string" }, "sample-rate": { type: "string" }, chapters: { type: "string" }, "source-chapters": { type: "string" }, "caption-manifest": { type: "string" }, force: { type: "boolean" }, "timeout-ms": { type: "string" } } });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error("Pass --" + token.name + " only once");
    seen.add(token.name);
  }
  if (values.out !== undefined && values.output !== undefined) throw new Error("Specify only one of --out and --output");
  if (values.chapters !== undefined && values["source-chapters"] !== undefined) {
    throw new Error("Choose either --chapters or --source-chapters");
  }
  const sampleRate = values["sample-rate"];
  if (sampleRate !== undefined && sampleRate !== "44100" && sampleRate !== "48000") {
    throw new Error("--sample-rate requires 44100 or 48000 Hz");
  }
  if (sampleRate !== undefined && values["audio-wav"] === undefined) throw new Error("--sample-rate requires --audio-wav");
  const out = values.out ?? values.output;
  if (!out || positionals.length === 0 || values.fps === undefined ||
      values["frames-per-chunk"] === undefined || values.duration === undefined) throw new Error(usages["combine-chunks"]);
  const positive = (value: string, flag: string) => {
    const n = Number(value);
    if (!/^\d+$/u.test(value) || !Number.isSafeInteger(n) || n < 1) throw new Error(flag + " requires a positive integer");
    return n;
  };
  const local = (path: string) => {
    if (!path || path.includes("://") || path.includes("\0") || path.startsWith("//") || path.startsWith("\\\\")) {
      throw new Error("combine-chunks requires local file paths");
    }
    return resolve(path);
  };
  const codec = values.codec ?? "h264";
  if (codec !== "h264" && codec !== "h265" && codec !== "av1") {
    throw new Error("combine-chunks --codec accepts h264, h265 or av1");
  }
  const total = positive(values.duration, "--duration");
  const fps = positive(values.fps, "--fps");
  const frames = values.frames;
  if (frames !== undefined && !/^\d+-\d*$/u.test(frames)) {
    throw new Error("combine-chunks --frames requires one inclusive range START-END or START-");
  }
  const range = cliFrameRange({ frames });
  const frameRange = range.startFrame === undefined ? undefined
    : [range.startFrame, range.endFrame === undefined ? null : range.endFrame - 1] as const;
  const outputLocation = local(out);
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("combine-chunks cancelled"));
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const chapters = values.chapters === undefined ? undefined : await readChapters(local(values.chapters));
    const sourceChapters = values["source-chapters"] === undefined ? undefined
      : await readChapters(local(values["source-chapters"]), "--source-chapters");
    const captionTracks = values["caption-manifest"] === undefined ? undefined
      : await readCaptionManifest(values["caption-manifest"], outputLocation, controller.signal);
    await combineChunks({ videoFiles: positionals.map(local), outputLocation, codec, fps,
      compositionDurationInFrames: total, framesPerChunk: positive(values["frames-per-chunk"], "--frames-per-chunk"),
      frameRange, chapters, sourceChapters, captionTracks,
      audioWav: values["audio-wav"] === undefined ? undefined : local(values["audio-wav"]),
      sampleRate: sampleRate === undefined ? undefined : Number(sampleRate),
      force: values.force, timeoutMs: values["timeout-ms"] === undefined ? undefined : positive(values["timeout-ms"], "--timeout-ms"),
      signal: controller.signal });
    console.log(JSON.stringify({ out: outputLocation, chunks: positionals.length,
      frames: (range.endFrame ?? total) - (range.startFrame ?? 0), fps }));
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function readBatchManifest(path: string, flag: "--cuts" | "--chapter-manifest" | "--caption-manifest" | "--narration-manifest" | "--props-manifest"): Promise<readonly unknown[]> {
  const limit = 64 * 1024;
  if (!path || path.includes("://") || path.includes("\0") || path.startsWith("//") || path.startsWith("\\\\")) {
    throw new Error(flag + " requires a local JSON file");
  }
  const file = resolve(path);
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) throw new Error(flag + " requires a local regular JSON file up to 64 KiB");
  const bytes = await Bun.file(file).slice(0, limit + 1).arrayBuffer();
  if (bytes.byteLength > limit) throw new Error(flag + " JSON exceeds 64 KiB");
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error(flag + " requires valid UTF-8 JSON"); }
  if (!Array.isArray(parsed)) throw new Error(flag + " requires a JSON array");
  return parsed;
}

async function readExportInputProps(
  values: { props?: string; "props-manifest"?: string[] },
  composition: string | undefined,
  command: "render" | "still" | "render-frames" | "compositions",
) {
  const manifest = values["props-manifest"];
  if (manifest === undefined) return readInputProps(values.props);
  if (manifest.length !== 1) throw new Error("Pass --props-manifest only once");
  if (!composition) throw new Error(command + " --props-manifest requires an explicit composition ID");
  const override = resolveBatchCompositionProps(await readBatchManifest(manifest[0]!, "--props-manifest")).get(composition);
  if (override === undefined) throw new Error("No props for " + command + " composition: " + composition);
  return mergeBatchCompositionProps(await readInputProps(values.props), override);
}

async function renderBatchCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args, allowPositionals: true, strict: true, tokens: true,
    options: { "out-dir": { type: "string" }, "artifacts-dir": { type: "string" }, composition: { type: "string", multiple: true },
      renderer: { type: "string" }, concurrency: { type: "string" }, codec: { type: "string" }, props: { type: "string" }, "props-manifest": { type: "string" },
      crf: { type: "string" }, "video-bitrate": { type: "string" }, "x264-preset": { type: "string" }, "pixel-format": { type: "string" }, "av1-preset": { type: "string" }, "sample-rate": { type: "string" }, "audio-bitrate": { type: "string" },
      width: { type: "string" }, height: { type: "string" }, fps: { type: "string" }, duration: { type: "string" },
      scale: { type: "string" }, font: { type: "string", multiple: true }, engine: { type: "string" },
      "timeout-ms": { type: "string" }, "metadata-timeout-ms": { type: "string" }, "total-timeout-ms": { type: "string" }, "env-file": { type: "string" },
      "remotion-entry": { type: "boolean" }, "public-dir": { type: "string" }, "asset-map": { type: "string" },
      progress: { type: "boolean" }, "dry-run": { type: "boolean" }, "skip-existing": { type: "boolean" },
      "verify-existing": { type: "boolean" }, "verify-decode": { type: "boolean" }, revision: { type: "string" },
      frames: { type: "string" }, cuts: { type: "string" }, "chapter-manifest": { type: "string" }, "caption-manifest": { type: "string" }, "narration-manifest": { type: "string" }, muted: { type: "boolean" }, "enforce-audio-track": { type: "boolean" }, "reuse-static-frames": { type: "boolean" } },
  });
  if (positionals.length !== 1 || !values["out-dir"]) throw new Error(usages["render-batch"]);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || token.name === "composition" || token.name === "font") continue;
    if (seen.has(token.name)) throw new Error("Pass --" + token.name + " only once");
    seen.add(token.name);
  }
  if (values.cuts !== undefined && values.frames !== undefined) throw new Error("Choose either --frames or --cuts");
  if (values["env-file"] !== undefined) await loadCliEnvironment(values["env-file"]);
  const timeout = (key: "timeout-ms" | "metadata-timeout-ms" | "total-timeout-ms") => {
    const value = values[key];
    if (value === undefined) return;
    if (!/^\d+$/u.test(value) || Number(value) < 1 || Number(value) > 2_147_483_647) {
      throw new Error("--" + key + " requires an integer from 1 to 2147483647");
    }
    return Number(value);
  };
  const concurrency = values.concurrency;
  if (concurrency !== undefined && !/^[12]$/u.test(concurrency)) throw new Error("--concurrency must be 1 or 2");
  const crf = values.crf;
  if (crf !== undefined && !/^\d+$/u.test(crf)) throw new Error("--crf requires a nonnegative integer");
  const sampleRate = values["sample-rate"];
  if (sampleRate !== undefined && sampleRate !== "44100" && sampleRate !== "48000") {
    throw new Error("--sample-rate requires 44100 or 48000 Hz");
  }
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error("Batch render cancelled"));
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const options: RenderBatchOptions = {
      input: positionals[0]!, outDir: values["out-dir"], artifactsDir: values["artifacts-dir"],
      compositionIds: values.composition, skipExisting: values["skip-existing"],
      verifyExisting: values["verify-existing"], verifyDecode: values["verify-decode"], revision: values.revision, reuseStaticFrames: values["reuse-static-frames"],
      ...videoRangeSelection({ frames: values.frames }),
      compositionProps: values["props-manifest"] === undefined ? undefined :
        await readBatchManifest(values["props-manifest"], "--props-manifest") as readonly BatchCompositionProps[],
      compositionRanges: values.cuts === undefined ? undefined :
        await readBatchManifest(values.cuts, "--cuts") as readonly BatchCompositionRanges[],
      compositionSourceChapters: values["chapter-manifest"] === undefined ? undefined :
        await readBatchManifest(values["chapter-manifest"], "--chapter-manifest") as readonly BatchCompositionChapters[],
      compositionCaptions: values["caption-manifest"] === undefined ? undefined :
        readBatchCompositionCaptions(await readBatchManifest(values["caption-manifest"], "--caption-manifest"),
          dirname(resolve(values["caption-manifest"]))),
      compositionNarration: values["narration-manifest"] === undefined ? undefined :
        readBatchNarrationManifest(await readBatchManifest(values["narration-manifest"], "--narration-manifest"),
          dirname(resolve(values["narration-manifest"]))),
      renderer: values.renderer as Renderer | undefined, concurrency: concurrency === undefined ? undefined : concurrency === "2" ? 2 : 1,
      codec: values.codec as RenderBatchOptions["codec"], muted: values.muted, enforceAudioTrack: values["enforce-audio-track"],
      sampleRate: sampleRate === undefined ? undefined : Number(sampleRate), audioBitrate: values["audio-bitrate"],
      crf: crf === undefined ? undefined : Number(crf), videoBitrate: values["video-bitrate"],
      x264Preset: values["x264-preset"] as X264Preset | undefined, av1Preset: values["av1-preset"] as Av1Preset | undefined,
      pixelFormat: values["pixel-format"] as RenderBatchOptions["pixelFormat"],
      inputProps: await readInputProps(values.props), configOverrides: cliConfigOverrides(values, "render-batch"),
      scale: values.scale === undefined ? undefined : Number(values.scale), fonts: values.font, engine: values.engine,
      timeoutMs: timeout("timeout-ms"), metadataTimeoutMs: timeout("metadata-timeout-ms"),
      totalTimeoutMs: timeout("total-timeout-ms"), signal: controller.signal,
      remotionEntry: values["remotion-entry"], publicDir: values["public-dir"], assetMapFile: values["asset-map"],
    };
    if (values["dry-run"]) {
      console.log(JSON.stringify({ plan: await planBatch(options) }, null, 2));
      return;
    }
    const skipped: BatchSkippedExport[] = [];
    const outputs = await renderBatch({
      ...options,
      onCompositionProgress: values.progress ? (id, progress) =>
        console.error("Rendrix batch progress " + JSON.stringify({ id, ...progress })) : undefined,
      onCompositionComplete: result => console.error("Rendrix batch complete " + JSON.stringify(result)),
      onCompositionSkipped: result => {
        skipped.push(result);
        console.error("Rendrix batch skipped " + JSON.stringify(result));
      },
    });
    console.log(JSON.stringify({ outputs, ...(options.skipExisting ? { skipped } : {}) }, null, 2));
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function cutTimelineCli(kind: "cut-captions" | "cut-chapters", args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true, options: {
    fps: { type: "string" }, duration: { type: "string" }, frames: { type: "string" }, format: { type: "string" },
  } });
  if (positionals.length !== 1 || values.fps === undefined || values.duration === undefined || values.frames === undefined) {
    throw new Error(usages[kind]);
  }
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error("Pass --" + token.name + " only once");
    seen.add(token.name);
  }
  const fps = isExactNtscFps(values.fps) ? values.fps : /^\d+$/u.test(values.fps) ? Number(values.fps) : undefined;
  if (fps === undefined || !/^\d+$/u.test(values.duration)) {
    throw new Error("--fps requires a positive integer or exact NTSC rate; --duration must be a positive integer");
  }
  const selection = videoRangeSelection({ frames: values.frames });
  const options = { ...selection, fps, durationInFrames: Number(values.duration) };
  const input = positionals[0]!;
  if (kind === "cut-chapters") {
    if (values.format !== undefined) throw new Error("cut-chapters always writes JSON; omit --format");
    const chapters = await readChapterArray(input) as readonly TimedMp4Chapter[];
    process.stdout.write(JSON.stringify(retimeChapters(chapters, options), null, 2) + "\n");
    return;
  }
  const format = values.format ?? "srt";
  if (format !== "srt" && format !== "vtt" && format !== "json") throw new Error("--format must be srt, vtt or json");
  if (input.includes("\0") || input.startsWith("//") || input.startsWith("\\")) throw new Error("Caption cuts require a local file path");
  const cues = await readCaptionFile(input, undefined, "Caption cuts");
  const result = retimeCaptions(cues, options);
  const serialized = format === "json" ? JSON.stringify(result, null, 2) + "\n"
    : format === "vtt" ? writePlainWebVtt(result.cues) : writeCutSrt(result.cues);
  if (format === "vtt" && Buffer.byteLength(serialized) > maxCaptionBytes) {
    throw new Error("WebVTT output exceeds 1 MiB after escaping; cut a shorter span or use SRT");
  }
  process.stdout.write(serialized);
}

async function reviewMp4Cli(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, strict: true,
    options: { captions: { type: "string", multiple: true }, "caption-track": { type: "string", multiple: true },
      "caption-language": { type: "string", multiple: true }, "start-time": { type: "string", multiple: true }, chapter: { type: "string", multiple: true },
      "embedded-chapters": { type: "boolean", multiple: true }, "embedded-captions": { type: "boolean", multiple: true } } });
  if (positionals.length !== 1 || (values.captions?.length ?? 0) > 1 || (values["caption-track"]?.length ?? 0) > 1 ||
      (values["caption-language"]?.length ?? 0) > 1 ||
      (values["start-time"]?.length ?? 0) > 1 || (values.chapter?.length ?? 0) > 1 ||
      (values["embedded-chapters"]?.length ?? 0) > 1 || (values["embedded-captions"]?.length ?? 0) > 1) {
    throw new Error(usages["review-mp4"]);
  }
  const track = values["caption-track"]?.[0];
  if (track !== undefined && (!/^\d{1,2}$/u.test(track) || Number(track) > 63)) {
    throw new Error("--caption-track must be a zero-based integer from 0 to 63");
  }
  const startTime = values["start-time"]?.[0];
  const chapter = values.chapter?.[0];
  if (chapter !== undefined && (!/^[1-9]\d?$/u.test(chapter) || Number(chapter) > 64)) {
    throw new Error("--chapter must be a one-based integer from 1 to 64");
  }
  if (chapter !== undefined && startTime !== undefined) throw new Error("Pass either --chapter or --start-time, not both");
  if (startTime !== undefined && !/^[0-9]{1,9}(?:[.][0-9]{1,3})?$/u.test(startTime)) {
    throw new Error("--start-time must be nonnegative decimal seconds with up to three fractional digits");
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    await withMp4Review({ input: positionals[0]!, captionsFile: values.captions?.[0],
      embeddedCaptionTrack: track === undefined ? undefined : Number(track),
      embeddedCaptionLanguage: values["caption-language"]?.[0],
      embeddedCaptions: values["embedded-captions"]?.[0], embeddedChapters: values["embedded-chapters"]?.[0],
      initialChapter: chapter === undefined ? undefined : Number(chapter), signal: stop.signal }, async ({ url }) => {
      const reviewUrl = new URL(url);
      if (startTime !== undefined) reviewUrl.searchParams.set("time", startTime);
      console.log(reviewUrl.href);
      if (!stop.signal.aborted) await new Promise<void>(done => stop.signal.addEventListener("abort", () => done(), { once: true }));
    });
  } catch (error) {
    if (!stop.signal.aborted || error !== stop.signal.reason) throw error;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function cliCutSelection(
  files: string[], composition: string | undefined, hasFrameFlags: boolean, command: "Preview" | "Render",
): Promise<Pick<RenderOptions, "startFrame" | "endFrame" | "frameRanges">> {
  if (files.length !== 1) throw new Error("Pass --cuts only once");
  if (hasFrameFlags) throw new Error("Choose either --frames or --cuts (do not combine --cuts with --start or --end)");
  if (!composition) throw new Error(command + " --cuts requires an explicit composition ID");
  const cuts = resolveBatchCompositionRanges(await readBatchManifest(files[0]!, "--cuts"));
  const selected = cuts.get(composition);
  if (!selected) throw new Error("No cut list for " + command.toLowerCase() + " composition: " + composition);
  return selected.length === 1 ? selected[0]! : { frameRanges: selected };
}

const previewRefreshWorker = process.env.RENDRIX_PREVIEW_REFRESH_WORKER === "1" && typeof process.send === "function";

async function main(args: string[]) {
  if (printCliHelp(args)) return;
  if (args.length === 0) throw new Error(generalHelp);
  if (args[0] === "render-batch") return renderBatchCli(args.slice(1));
  if (args[0] === "stitch-frames") return stitchFramesCli(args.slice(1));
  if (args[0] === "combine-chunks") return combineChunksCli(args.slice(1));
  if (args[0] === "extract-audio") return extractAudioCli(args.slice(1));
  if (args[0] === "review-mp4") return reviewMp4Cli(args.slice(1));
  if (args[0] === "replace-audio") return replaceAudioCli(args.slice(1));
  if (args[0] === "set-default-audio") return defaultAudioCli(args.slice(1));
  if (args[0] === "set-default-caption") return defaultCaptionCli(args.slice(1));
  if (args[0] === "remove-audio") return removeAudioCli(args.slice(1));
  if (args[0] === "remove-captions") return removeCaptionsCli(args.slice(1));
  if (args[0] === "add-audio") return addAudioCli(args.slice(1));
  if (args[0] === "add-captions") return addCaptionsCli(args.slice(1));
  if (args[0] === "set-chapters") return setChaptersCli(args.slice(1));
  if (args[0] === "extract-captions") return extractCaptionsCli(args.slice(1));
  if (args[0] === "cut-captions" || args[0] === "cut-chapters") return cutTimelineCli(args[0], args.slice(1));
  if (args[0] === "extract-chapters") return extractChaptersCli(args.slice(1));
  if (args[0] === "silent-parts") return silentPartsCli(args.slice(1));
  if (args[0] === "still") {
    // parseArgs otherwise treats a separate negative frame as another option.
    for (let i = 1; i < args.length && args[i] !== "--"; i++) {
      const next = args[i + 1];
      if (args[i] === "--frame" && next !== undefined && /^-\d+$/.test(next)) {
        args.splice(i, 2, "--frame=" + next);
      }
    }
  }
  const { positionals, values, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { refreshable: { type: "boolean" }, cuts: { type: "string", multiple: true }, "narration-manifest": { type: "string", multiple: true }, "chapter-manifest": { type: "string", multiple: true }, "props-manifest": { type: "string", multiple: true }, "follow-local": { type: "boolean" }, "source-root": { type: "string" }, "save-mp4": { type: "string", multiple: true }, "embed-captions": { type: "string", multiple: true }, captions: { type: "string", multiple: true }, "caption-manifest": { type: "string", multiple: true }, "caption-track": { type: "string", multiple: true }, chapters: { type: "string", multiple: true }, "source-chapters": { type: "string", multiple: true }, "artifacts-dir": { type: "string", multiple: true }, sequence: { type: "boolean" }, "image-sequence-pattern": { type: "string" }, transparent: { type: "boolean" }, "number-of-gif-loops": { type: "string" }, "prores-profile": { type: "string" }, "prores-bits-per-macroblock": { type: "string" }, "every-nth-frame": { type: "string" }, "pixel-format": { type: "string" }, scale: { type: "string" }, codec: { type: "string" }, output: { type: "string" }, "image-format": { type: "string" }, "jpeg-quality": { type: "string" }, crf: { type: "string" }, "video-bitrate": { type: "string" }, "max-rate": { type: "string" }, "buffer-size": { type: "string" }, gop: { type: "string" }, metadata: { type: "string", multiple: true }, "x264-preset": { type: "string" }, "x265-preset": { type: "string" }, "av1-preset": { type: "string" }, "color-space": { type: "string" }, width: { type: "string" }, height: { type: "string" }, fps: { type: "string" }, duration: { type: "string" }, muted: { type: "boolean" }, "reuse-static-frames": { type: "boolean" }, "enforce-audio-track": { type: "boolean" }, "separate-audio-to": { type: "string" }, progress: { type: "boolean" }, "no-overwrite": { type: "boolean" }, overwrite: { type: "string", multiple: true }, audio: { type: "boolean" }, "audio-tracks": { type: "string" }, loop: { type: "boolean" }, "audio-bitrate": { type: "string" }, "audio-codec": { type: "string" }, "sample-rate": { type: "string" }, "remotion-entry": { type: "boolean" }, "public-dir": { type: "string" }, "asset-map": { type: "string" }, "env-file": { type: "string", multiple: true }, composition: { type: "string" }, resolved: { type: "boolean" }, props: { type: "string" }, "audio-wav": { type: "string" }, font: { type: "string", multiple: true }, encoder: { type: "string" }, "raw-frames": { type: "string" }, out: { type: "string" }, renderer: { type: "string", default: "auto" }, engine: { type: "string" }, stills: { type: "string" }, frames: { type: "string" }, "timeout-ms": { type: "string" }, "metadata-timeout-ms": { type: "string" }, start: { type: "string" }, end: { type: "string" }, frame: { type: "string" } } });
  if (values["props-manifest"] !== undefined && !["preview", "render", "still", "render-frames", "compositions"].includes(positionals[0] ?? "")) {
    throw new Error("--props-manifest is only supported by preview, render, render-batch, still, render-frames, or compositions --resolved");
  }
  if (values["narration-manifest"] !== undefined && !["preview", "render"].includes(positionals[0] ?? "")) {
    throw new Error("--narration-manifest is only supported by preview, render, or render-batch");
  }
  if (values["chapter-manifest"] !== undefined && !["preview", "render"].includes(positionals[0] ?? "")) {
    throw new Error("--chapter-manifest is only supported by preview, render, or render-batch");
  }
  if (values.cuts !== undefined && !["preview", "render"].includes(positionals[0] ?? "")) throw new Error("--cuts is only supported by preview, render, or render-batch");
  const envFiles = values["env-file"] ?? [];
  if (envFiles.length > 1) throw new Error("Pass --env-file only once");
  if (values.refreshable) {
    if (positionals[0] !== "preview" || !values.audio || previewRefreshWorker) {
      throw new Error("--refreshable requires rendrix preview --audio");
    }
    if (values["save-mp4"] !== undefined || values["embed-captions"] !== undefined) {
      throw new Error("--refreshable cannot save or embed into a fixed MP4. Download the generation from the preview.");
    }
    const refreshTokens = tokens.filter(token => token.kind === "option" && token.name === "refreshable");
    if (refreshTokens.length !== 1) throw new Error("Pass --refreshable only once");
    const workerArgs = args.filter((_, index) => index !== refreshTokens[0]!.index);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    try {
      const self = fileURLToPath(import.meta.url);
      return await withPreviewRefreshSite(signal => startPreviewGeneration(self, workerArgs, signal), async url => {
        console.log(url.href);
        if (!controller.signal.aborted) await new Promise<void>(resolve =>
          controller.signal.addEventListener("abort", () => resolve(), { once: true }));
      }, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
    return;
  }
  if (envFiles[0] !== undefined) {
    if (!["render", "still", "compositions", "preview", "render-frames", "check-compatibility"].includes(positionals[0] ?? "")) {
      throw new Error("--env-file requires render, still, compositions, preview, render-frames or check-compatibility");
    }
    await loadCliEnvironment(envFiles[0]);
  }
  if (values.resolved !== undefined && positionals[0] !== "compositions") {
    throw new Error("--resolved only applies to rendrix compositions");
  }
  const nativeSequence = positionals[0] === "render-frames";
  const individualFrameList = /^\d+(?:,\d+)+$/.test(values.frames ?? "");
  const implicitSequence = positionals[0] === "render" && individualFrameList;
  const sequence = positionals[0] === "render" && (values.sequence === true || implicitSequence);
  if (values["reuse-static-frames"] && (positionals[0] !== "render" || sequence)) {
    throw new Error("--reuse-static-frames only applies to video render and render-batch");
  }
  const savedPreviews = values["save-mp4"] ?? [];
  if (savedPreviews.length > 1) throw new Error("Pass --save-mp4 only once");
  const saveMp4 = savedPreviews[0];
  if (saveMp4 !== undefined && positionals[0] !== "preview") {
    throw new Error("--save-mp4 only applies to rendrix preview");
  }
  const captionFiles = values.captions ?? [];
  if (captionFiles.length > 1) throw new Error("Pass --captions only once");
  const captionsFile = captionFiles[0];
  const embedded = values["embed-captions"] ?? [];
  if (embedded.length > 1) throw new Error("Pass --embed-captions only once");
  const embedCaptionsLanguage = embedded[0];
  const captionManifests = values["caption-manifest"] ?? [];
  if (captionManifests.length > 1) throw new Error("Pass --caption-manifest only once");
  const captionManifest = captionManifests[0];
  const previewCaptionManifest = positionals[0] === "preview" ? captionManifest : undefined;
  const previewCaptionTracks = values["caption-track"] ?? [];
  if (previewCaptionTracks.length > 1) throw new Error("Pass --caption-track only once");
  const previewCaptionTrack = previewCaptionTracks[0];
  if (previewCaptionTrack !== undefined) {
    if (previewCaptionManifest === undefined) throw new Error("Preview --caption-track requires --caption-manifest");
    if (!/^\d{1,2}$/u.test(previewCaptionTrack) || Number(previewCaptionTrack) > 15) {
      throw new Error("Preview --caption-track must be a zero-based integer from 0 to 15");
    }
  }
  if (previewCaptionManifest !== undefined && captionsFile !== undefined) {
    throw new Error("Choose either --caption-manifest or --captions in preview");
  }
  if (captionManifest !== undefined && previewCaptionManifest === undefined) {
    if (positionals[0] !== "render" || sequence || nativeSequence) {
      throw new Error("--caption-manifest only applies to rendrix preview, MP4 render or add-captions");
    }
    if (captionsFile !== undefined || embedCaptionsLanguage !== undefined) {
      throw new Error("Choose either --caption-manifest or --captions with --embed-captions");
    }
  }
  const renderCaptions = positionals[0] === "render" && !sequence && embedCaptionsLanguage !== undefined;
  if (captionsFile !== undefined && positionals[0] !== "preview" && !renderCaptions) {
    throw new Error("--captions requires audio preview mode (--audio) or render --embed-captions");
  }
  if (embedCaptionsLanguage !== undefined) {
    if (positionals[0] !== "preview" && !renderCaptions) throw new Error("--embed-captions only applies to rendrix preview or MP4 render");
    if (!/^[a-z]{3}$/u.test(embedCaptionsLanguage)) throw new Error("--embed-captions expects an ISO 639-2 language such as jpn");
    if (positionals[0] === "preview" && (saveMp4 === undefined || (captionsFile === undefined && previewCaptionManifest === undefined))) {
      throw new Error("--embed-captions requires --save-mp4 and --captions or --caption-manifest in preview");
    }
    if (renderCaptions && captionsFile === undefined) throw new Error("Render --embed-captions requires --captions");
  }
  const chapterFiles = values.chapters ?? [];
  if (chapterFiles.length > 1) throw new Error("Pass --chapters only once");
  if (chapterFiles[0] !== undefined && positionals[0] !== "preview" && (positionals[0] !== "render" || sequence)) {
    throw new Error("--chapters only applies to rendrix render MP4");
  }
  const sourceChapterFiles = values["source-chapters"] ?? [];
  if (sourceChapterFiles.length > 1) throw new Error("Pass --source-chapters only once");
  if (sourceChapterFiles[0] !== undefined) {
    if (chapterFiles[0] !== undefined) throw new Error("Choose either --chapters or --source-chapters");
    if (positionals[0] !== "preview" && (positionals[0] !== "render" || sequence)) {
      throw new Error("--source-chapters only applies to rendrix render MP4 or audio preview");
    }
  }
  const tracksFile = values["audio-tracks"];
  if (tracksFile !== undefined) {
    if (!["preview", "render"].includes(positionals[0] ?? "") || sequence) {
      throw new Error("--audio-tracks only applies to rendrix render media or preview");
    }
    if (values["audio-wav"] !== undefined) throw new Error("Choose either --audio-wav or --audio-tracks");
    if (values.muted) throw new Error("--audio-tracks cannot be combined with --muted");
  }
  const artifactDirs = values["artifacts-dir"] ?? [];
  if (artifactDirs.length > 1) throw new Error("Pass --artifacts-dir only once");
  const artifactDir = artifactDirs[0];
  if (artifactDir !== undefined && !["render", "still", "render-frames"].includes(positionals[0] ?? "")) {
    throw new Error("--artifacts-dir only applies to rendrix render, still, and render-frames");
  }
  if ((values.overwrite?.length ?? 0) > 1) throw new Error("Pass --overwrite only once");
  const overwriteFlag = values.overwrite?.[0];
  if (overwriteFlag !== undefined || values["no-overwrite"]) {
    if (!["render", "still", "render-frames"].includes(positionals[0] ?? "")) {
      throw new Error("Overwrite options only apply to single-file render and still exports, or image sequences");
    }
    if (overwriteFlag !== undefined && overwriteFlag !== "true" && overwriteFlag !== "false") {
      throw new Error("--overwrite accepts true or false");
    }
    if (overwriteFlag === "true" && values["no-overwrite"]) {
      throw new Error("--overwrite=true conflicts with --no-overwrite");
    }
  }
  const overwrite = values["no-overwrite"] || overwriteFlag === "false" ? false
    : overwriteFlag === "true" ? true : undefined;
  if ((nativeSequence || sequence) && overwrite === true) {
    throw new Error("Image sequences do not support --overwrite=true; use --no-overwrite to add new frames");
  }
  if (values.metadata !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--metadata only applies to rendrix render video exports");
  }
  if (values["separate-audio-to"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--separate-audio-to only applies to video renders");
  }
  const metadata = values.metadata === undefined ? undefined : Object.create(null) as Record<string, string>;
  if (metadata) {
    const keys = new Set<string>();
    for (const entry of values.metadata!) {
      const delimiter = entry.indexOf("=");
      if (delimiter < 1) throw new Error("--metadata expects key=value");
      const key = entry.slice(0, delimiter);
      const normalized = key.toLowerCase();
      if (keys.has(normalized)) throw new Error(`Duplicate --metadata key: ${key}`);
      keys.add(normalized);
      metadata[key] = entry.slice(delimiter + 1);
    }
  }
  if (values.sequence && !sequence) throw new Error("--sequence is only supported by rendrix render");
  if (values["image-sequence-pattern"] !== undefined && !sequence && !nativeSequence) {
    throw new Error("--image-sequence-pattern requires render-frames or render image sequence mode");
  }
  const sampleRate = values["sample-rate"];
  if (sampleRate !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--sample-rate only applies to audio or video exports");
  }
  if (sampleRate !== undefined && sampleRate !== "44100" && sampleRate !== "48000") {
    throw new Error("--sample-rate requires 44100 or 48000 Hz");
  }
  if (values["audio-codec"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--audio-codec only applies to rendrix render video exports");
  }
  if ((values["max-rate"] !== undefined || values["buffer-size"] !== undefined)
      && (positionals[0] !== "render" || sequence)) {
    throw new Error("--max-rate and --buffer-size only apply to MP4, MKV or WebM video exports");
  }
  const gop = values.gop;
  if (gop !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--gop only applies to video exports");
  }
  if (gop !== undefined && !/^\d+$/.test(gop)) {
    throw new Error("--gop requires a positive integer in frames");
  }
  if (values["video-bitrate"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--video-bitrate only applies to MP4, MKV or WebM video in rendrix render");
  }
  if (values["color-space"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--color-space only applies to rendrix render media exports");
  }
  if (values["x265-preset"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--x265-preset requires H.265 video render");
  }
  if (values["av1-preset"] !== undefined) {
    if (positionals[0] !== "render" || sequence) throw new Error("--av1-preset requires AV1 video render");
    if (!["quality", "balanced", "draft"].includes(values["av1-preset"])) throw new Error("--av1-preset requires quality, balanced or draft");
  }
  if (values["audio-bitrate"] !== undefined && (positionals[0] !== "render" || sequence)) {
    throw new Error("--audio-bitrate only applies to compressed audio in rendrix render");
  }
  const gifLoops = values["number-of-gif-loops"];
  if (gifLoops !== undefined && (positionals[0] !== "render" || !/^\d+$/.test(gifLoops))) {
    throw new Error("--number-of-gif-loops requires rendrix render and an integer from 0 to 65535");
  }
  const nth = values["every-nth-frame"];
  if (nth !== undefined && (!["render", "render-frames"].includes(positionals[0] ?? "") ||
      !/^\d+$/.test(nth) || Number(nth) < 1 || Number(nth) > 0xffffffff)) {
    throw new Error("--every-nth-frame requires rendrix render or render-frames and a positive integer up to 4294967295");
  }
  if (nth !== undefined && (implicitSequence || (nativeSequence && individualFrameList))) {
    throw new Error("Do not combine --every-nth-frame with a list of individual frames");
  }
  if (values.codec !== undefined && positionals[0] !== "render") {
    throw new Error("--codec is only supported by rendrix render");
  }
  if (["render", "still", "render-frames"].includes(positionals[0] ?? "")) {
    // parseArgs keeps only the last value of a non-repeatable string option.
    const destinations = tokens.filter(token => token.kind === "option" && (token.name === "out" || token.name === "output"));
    if (destinations.length > 1) {
      throw new Error("Specify the output only once, either as an argument, --out or --output");
    }
  }
  if (!["render", "still", "render-frames"].includes(positionals[0] ?? "") && values.output !== undefined) {
    throw new Error("--output is only supported by rendrix render, still, and render-frames");
  }
  if (values.loop !== undefined && positionals[0] !== "preview") {
    throw new Error("--loop is only supported by rendrix preview");
  }
  const assetMapFile = values["asset-map"];
  if (positionals[0] === "check-compatibility" && assetMapFile !== undefined && !assetMapFile.trim()) {
    throw new Error("--asset-map requires a nonempty local manifest path");
  }
  if (assetMapFile !== undefined && positionals[0] !== "check-compatibility" &&
      (!values["remotion-entry"] || !["compositions", "preview", "render", "render-frames", "still"].includes(positionals[0] ?? ""))) {
    throw new Error("--asset-map requires a Remotion entry (compositions, preview, render, render-frames or still)");
  }
  const imageCommand = sequence || ["still", "render-frames"].includes(positionals[0] ?? "");
  if (!imageCommand && values["image-format"] !== undefined && positionals[0] !== "render") {
    throw new Error("--image-format is only supported by rendrix render, still and render-frames");
  }
  if (!imageCommand && values["jpeg-quality"] !== undefined) {
    throw new Error("--jpeg-quality requires a still or image sequence");
  }
  const jpegQuality = values["jpeg-quality"];
  if (jpegQuality !== undefined && !/^\d+$/.test(jpegQuality)) throw new Error("--jpeg-quality requires an integer from 0 to 100");
  const imageFormat = values["image-format"] as StillFormat | undefined;
  if (values.scale !== undefined && !["still", "render", "render-frames", "preview"].includes(positionals[0] ?? "")) {
    throw new Error("--scale is only supported by rendrix still, render, render-frames and preview");
  }
  if (values.transparent && !["still", "render", "render-frames"].includes(positionals[0] ?? "")) {
    throw new Error("--transparent is only supported by rendrix still, render and render-frames");
  }
  const pixelFormat = values["pixel-format"];
  const proresBits = values["prores-bits-per-macroblock"];
  if (proresBits !== undefined && positionals[0] !== "render") throw new Error("--prores-bits-per-macroblock requires rendrix render");
  if (proresBits !== undefined && !/^\d+$/u.test(proresBits)) {
    throw new Error("--prores-bits-per-macroblock must be an integer from 128 to 8192");
  }
  const profile = values["prores-profile"] as ProResProfile | undefined;
  if (profile !== undefined && positionals[0] !== "render") throw new Error("--prores-profile requires rendrix render");
  // Retain undefined so composition metadata can supply a default. A specified
  // opaque format (including yuv420p) remains an explicit override.
  const transparent = pixelFormat === undefined ? values.transparent
    : !!values.transparent || pixelFormat === "yuva420p" || pixelFormat === "yuva444p10le";
  if (pixelFormat !== undefined) {
    if (positionals[0] !== "render") throw new Error("--pixel-format is only supported by rendrix render");
    if (!["yuv420p", "yuva420p", "yuv422p", "yuv444p", "yuv420p10le", "yuv422p10le", "yuv444p10le", "yuva444p10le"].includes(pixelFormat)) throw new Error("--pixel-format accepts yuv420p or yuva420p, 8-bit 4:2:2/4:4:4 for H.264, yuv420p10le for H.265 or AV1, and 10-bit 4:2:2/4:4:4 for ProRes");
    if (values.transparent && !pixelFormat.startsWith("yuva")) throw new Error(`--transparent conflicts with --pixel-format ${pixelFormat}`);
  }
  const scale = values.scale === undefined ? undefined : Number(values.scale);
  const configOverrides = cliConfigOverrides(values, positionals[0], values.resolved);
  const metadataTimeout = values["metadata-timeout-ms"];
  let metadataTimeoutMs: number | undefined;
  if (metadataTimeout !== undefined) {
    if (!["render", "still", "compositions", "preview", "render-frames"].includes(positionals[0] ?? "")) {
      throw new Error("--metadata-timeout-ms applies only to render, still, compositions, preview and render-frames");
    }
    const value = Number(metadataTimeout);
    if (!/^\d+$/u.test(metadataTimeout) || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
      throw new Error("--metadata-timeout-ms requires an integer from 1 to 2147483647");
    }
    metadataTimeoutMs = value;
  }
  if ((values.crf !== undefined || values["x264-preset"] !== undefined) && positionals[0] !== "render") {
    throw new Error("--crf and --x264-preset are only supported by rendrix render");
  }
  if (values.crf !== undefined && !/^\d+$/.test(values.crf)) {
    throw new Error("--crf requires an integer from 0 to 51");
  }
  if (values["enforce-audio-track"] && (positionals[0] !== "render" || sequence)) {
    throw new Error("--enforce-audio-track only applies to rendrix render video exports");
  }
  if (values.muted && positionals[0] !== "render") {
    throw new Error("--muted is only supported by rendrix render");
  }
  if (values.progress && !["render", "render-frames"].includes(positionals[0] ?? "")) {
    throw new Error("--progress is only supported by rendrix render and render-frames");
  }
  if ((values["follow-local"] || values["source-root"] !== undefined) && positionals[0] !== "check-compatibility") {
    throw new Error("--follow-local and --source-root require check-compatibility");
  }
  if (positionals[0] === "doctor" && positionals.length === 1) {
    const child = Bun.spawn([await resolveEngine(values.engine), "doctor"], { stdout: "inherit", stderr: "inherit" });
    process.exitCode = await child.exited;
  } else if (positionals[0] === "check-compatibility") {
    const allowed = ["renderer", "env-file", "asset-map", "public-dir", "follow-local", "source-root"];
    if (positionals.length !== 2 || Object.keys(values).some(key => !allowed.includes(key))) {
      throw new Error(usages["check-compatibility"]);
    }
    const { checkCompatibility } = await import("./check-compatibility");
    const report = await checkCompatibility(positionals[1]!, {
      assetMapPath: assetMapFile ?? process.env.RENDRIX_ASSET_MAP, publicDir: values["public-dir"], followLocal: values["follow-local"], sourceRoot: values["source-root"],
    });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.issues.length ? 1 : 0;
  } else if (positionals[0] === "compositions") {
    const allowed = new Set(["renderer", "remotion-entry", "public-dir", "asset-map", "env-file", "props", "props-manifest",
      "metadata-timeout-ms", "resolved", "composition", ...Object.keys(configFlags)]);
    if (positionals.length !== 2 || Object.keys(values).some(key => !allowed.has(key))) {
      throw new Error(usages["compositions"]);
    }
    if (values.composition !== undefined && (!values.resolved || values.composition.trim() === "")) {
      throw new Error("compositions --composition needs --resolved and a nonempty ID");
    }
    if (values["props-manifest"] !== undefined && !values.resolved) {
      throw new Error("compositions --props-manifest needs --resolved");
    }
    const input = positionals[1]!;
    const options = { remotionEntry: values["remotion-entry"], publicDir: values["public-dir"],
      assetMapFile, inputProps: await readExportInputProps(values, values.composition, "compositions"), metadataTimeoutMs };
    const result = values.resolved
      ? await getCompositions({ ...options, input, compositionId: values.composition, configOverrides })
      : await listCompositions(input, options);
    console.log(JSON.stringify(result, null, 2));
  } else if (positionals[0] === "preview") {
    if (scale !== undefined && !(scale > 0 && scale <= 16)) {
      throw new Error("Preview scale must be greater than 0 and at most 16");
    }
    const allowed = ["renderer", "engine", "font", "remotion-entry", "public-dir", "asset-map", "env-file", "composition", "props", "props-manifest", "audio", "save-mp4", "embed-captions", "loop", "captions", "caption-manifest", "caption-track", "chapters", "source-chapters", "chapter-manifest", "narration-manifest", "audio-wav", "audio-tracks", "timeout-ms", "metadata-timeout-ms", "frames", "cuts", "frame", "scale", ...Object.keys(configFlags)];
    if (positionals.length < 2 || positionals.length > 3 || Object.keys(values).some(key => !allowed.includes(key))) {
      throw new Error(usages["preview"]);
    }
    const audio = values.audio || values["audio-wav"] !== undefined || tracksFile !== undefined;
    if (captionsFile !== undefined && !audio) throw new Error("--captions requires audio preview mode (--audio)");
    if (previewCaptionManifest !== undefined && !audio) {
      throw new Error("--caption-manifest requires audio preview mode (--audio)");
    }
    if (chapterFiles[0] !== undefined && !audio) throw new Error("--chapters requires audio preview mode (--audio)");
    if (sourceChapterFiles[0] !== undefined && !audio) throw new Error("--source-chapters requires audio preview mode (--audio)");
    const frames = values.frames;
    const multi = /^\d+-\d+(?:,\d+-\d+)*,\d+-\d*$/.test(frames ?? "");
    if (!multi && frames !== undefined && !/^\d+-\d*$/.test(frames)) {
      throw new Error("Preview --frames expects one contiguous range, or a list of inclusive ranges with an optional open last range");
    }
    let range: Pick<RenderOptions, "startFrame" | "endFrame" | "frameRanges"> = multi ? sequenceRanges(frames) : cliFrameRange({ frames });
    if (positionals[2] !== undefined && values.composition !== undefined) {
      throw new Error("Specify the composition ID only once, either as an argument or with --composition");
    }
    const composition = positionals[2] ?? values.composition;
    const narrationManifest = values["narration-manifest"];
    if (narrationManifest !== undefined) {
      if (narrationManifest.length !== 1) throw new Error("Pass --narration-manifest only once");
      if (values["audio-wav"] !== undefined || tracksFile !== undefined) {
        throw new Error("Choose only one of --audio-wav, --audio-tracks or --narration-manifest");
      }
      if (!audio) throw new Error("--narration-manifest requires audio preview mode (--audio)");
      if (!composition) throw new Error("Preview --narration-manifest requires an explicit composition ID");
    }
    const narrationPath = narrationManifest?.[0];
    const sourceNarration = narrationPath === undefined ? undefined :
      readBatchNarrationManifest(await readBatchManifest(narrationPath, "--narration-manifest"),
        dirname(resolve(narrationPath))).find(entry => entry.id === composition);
    const audioTracks = tracksFile === undefined ? undefined : await readAudioTracks(tracksFile);
    if (values.cuts !== undefined) range = await cliCutSelection(values.cuts, composition, frames !== undefined, "Preview");
    const chapterManifest = values["chapter-manifest"];
    if (chapterManifest !== undefined) {
      if (chapterManifest.length !== 1) throw new Error("Pass --chapter-manifest only once");
      if (chapterFiles.length || sourceChapterFiles.length) {
        throw new Error("Choose only one of --chapters, --source-chapters or --chapter-manifest");
      }
      if (!audio) throw new Error("--chapter-manifest requires audio preview mode (--audio)");
      if (!composition) throw new Error("Preview --chapter-manifest requires an explicit composition ID");
    }
    const chapters = chapterFiles[0] === undefined ? undefined : await readChapters(chapterFiles[0]);
    const sourceChapters = chapterManifest !== undefined
      ? resolveBatchSourceChapters(await readBatchManifest(chapterManifest[0]!, "--chapter-manifest")).get(composition!)
      : sourceChapterFiles[0] === undefined ? undefined : await readChapters(sourceChapterFiles[0], "--source-chapters");
    const propsManifest = values["props-manifest"];
    if (propsManifest !== undefined && propsManifest.length !== 1) throw new Error("Pass --props-manifest only once");
    if (propsManifest !== undefined && !composition) throw new Error("Preview --props-manifest requires an explicit composition ID");
    const overrides = propsManifest === undefined ? undefined :
      resolveBatchCompositionProps(await readBatchManifest(propsManifest[0]!, "--props-manifest")).get(composition!);
    const inputProps = mergeBatchCompositionProps(await readInputProps(values.props), overrides);
    const initialFrame = values.frame === undefined ? undefined : Number(values.frame);
    if (values.frame !== undefined && (!/^\d+$/.test(values.frame) || !Number.isSafeInteger(initialFrame))) {
      throw new Error("Preview --frame requires a nonnegative safe integer source frame");
    }
    const stop = new AbortController();
    const cancel = () => stop.abort();
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    if (previewRefreshWorker) process.once("disconnect", cancel);
    try {
      let subtitleTracks: Parameters<typeof withPreviewServer>[0]["subtitleTracks"];
      if (previewCaptionManifest !== undefined) {
        const tracks = await readPreviewCaptionManifest(previewCaptionManifest, saveMp4, composition, stop.signal);
        const index = Number(previewCaptionTrack ?? 0);
        const track = tracks[index];
        if (!track) throw new Error("Preview caption track " + index + " not found; manifest has " + tracks.length + " track(s)");
        if (embedCaptionsLanguage !== undefined && embedCaptionsLanguage !== (track.language ?? "und")) {
          throw new Error("--embed-captions language must match the selected manifest track (" + (track.language ?? "und") + ")");
        }
        subtitleTracks = { tracks, initial: index };
      }
      await withPreviewServer({
        input: positionals[1]!, engine: values.engine, fonts: values.font, renderer: values.renderer as Renderer,
        audio, audioWav: values["audio-wav"], audioTracks, sourceNarration, captionsFile, subtitleTracks, chapters, sourceChapters, saveMp4, embedCaptionsLanguage, scale, signal: stop.signal,
        ...range, initialFrame, initialLoop: values.loop, configOverrides,
        timeoutMs: values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]), metadataTimeoutMs,
        remotionEntry: values["remotion-entry"], publicDir: values["public-dir"], assetMapFile,
        composition, inputProps,
      }, async ({ url }) => {
        if (previewRefreshWorker) process.send!({ rendrixPreviewReady: url.href });
        else console.log(url.href);
        if (!stop.signal.aborted) await new Promise<void>(resolve => stop.signal.addEventListener("abort", () => resolve(), { once: true }));
      });
    } catch (error) {
      if (!stop.signal.aborted || error !== stop.signal.reason) throw error;
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      if (previewRefreshWorker) {
        process.off("disconnect", cancel);
        if (process.connected) process.disconnect?.();
      }
    }
  } else if (nativeSequence || sequence) {
    if (values.cuts !== undefined) throw new Error("--cuts requires a media export; use --frames for image sequences");
    if (values["narration-manifest"] !== undefined) throw new Error("--narration-manifest requires an audio-capable media export");
    if (values["chapter-manifest"] !== undefined) throw new Error("--chapter-manifest requires MP4 video output");
    const { out, composition } = cliDestination(positionals, values);
    const allowed = ["out", "renderer", "engine", "font", "remotion-entry", "public-dir", "asset-map", "env-file",
      "composition", "props", "props-manifest", "timeout-ms", "metadata-timeout-ms", "start", "end", "frames", "every-nth-frame", "scale", "progress", "transparent", "image-format", "jpeg-quality", "artifacts-dir", "image-sequence-pattern", "overwrite", "no-overwrite", ...Object.keys(configFlags)];
    allowed.push("output");
    if (sequence) allowed.push("sequence");
    if (artifactDir !== undefined && !out) throw new Error("--artifacts-dir requires an explicit image output directory");
    if (implicitSequence && !values.sequence && out &&
        (isMp4Output(out) || isMkvOutput(out) || isMovOutput(out) || isWebmOutput(out) || isGifOutput(out) ||
          audioFormatForOutput(out) || /\.(?:png|jpe?g|webp)$/i.test(out))) {
      throw new Error("A comma-separated list of individual frames writes images. Pass a new directory instead of a media filename.");
    }
    if (positionals.length < 2 || positionals.length > 4 ||
        !out || Object.keys(values).some(key => !allowed.includes(key))) {
      if (sequence) throw new Error(usages["sequence"]);
      throw new Error(usages["render-frames"]);
    }
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error("Image sequence cancelled"));
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    try {
      // Keep the dedicated command's historical single-number frame count.
      const selection = sequence || values.frames?.includes(",")
        ? sequenceRanges(values.frames, values.start, values.end) : cliFrameRange(values);
      const inputProps = await readExportInputProps(values, composition, nativeSequence ? "render-frames" : "render");
      const result = await withCliArtifactDirectory(artifactDir, { files: [], folders: [out] }, onArtifact => renderFrames({
        input: positionals[1]!, out, scale, configOverrides, transparent: values.transparent,
        reuseOutputDir: overwrite === false,
        everyNthFrame: nth === undefined ? undefined : Number(nth),
        imageFormat: imageFormat ?? (sequence ? (implicitSequence && !values.sequence ? "png" : "jpeg") : undefined),
        imageSequencePattern: values["image-sequence-pattern"] ?? (sequence ? "element-[frame].[ext]" : undefined),
        jpegQuality: jpegQuality === undefined ? undefined : Number(jpegQuality),
        ...selection, signal: controller.signal,
        timeoutMs: values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]), metadataTimeoutMs,
        renderer: values.renderer as Renderer, engine: values.engine, fonts: values.font,
        remotionEntry: values["remotion-entry"], publicDir: values["public-dir"], assetMapFile,
        composition, inputProps, onArtifact,
        onProgress: values.progress ? reportFrameProgress : undefined,
      }));
      printExportResult(result, values.progress);
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
  } else if (positionals[0] === "still") {
    const { frame } = values;
    const { out, composition } = cliDestination(positionals, values, true, values["remotion-entry"]);
    const allowed = ["image-format", "jpeg-quality", "scale", "transparent", "frame", "width", "height", "fps", "duration", "timeout-ms", "metadata-timeout-ms", "overwrite", "no-overwrite", "out", "output", "renderer", "engine", "font", "remotion-entry", "public-dir", "asset-map", "env-file", "composition", "props", "props-manifest", "artifacts-dir"];
    if (positionals.length < 2 || positionals.length > 4 || out === "" || (out === undefined && !values["remotion-entry"]) || Object.keys(values).some(key => !allowed.includes(key))) {
      throw new Error(usages["still"]);
    }
    if (frame !== undefined && !/^-?\d+$/.test(frame)) throw new Error("--frame requires a signed integer");
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error("Still render cancelled"));
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    try {
      const inputProps = await readExportInputProps(values, composition, "still");
      const options = {
        input: positionals[1]!, frame: frame === undefined ? undefined : Number(frame),
        imageFormat,
        jpegQuality: jpegQuality === undefined ? undefined : Number(jpegQuality),
        scale, configOverrides, transparent: values.transparent, overwrite, signal: controller.signal,
        timeoutMs: values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]), metadataTimeoutMs,
        renderer: values.renderer as Renderer, publicDir: values["public-dir"], assetMapFile,
        composition, inputProps, fonts: values.font, engine: values.engine,
      };
      const result = out === undefined ? await renderStillWithDefaultOutput(options, artifactDir)
        : await withCliArtifactDirectory(artifactDir, { files: [out] }, onArtifact =>
          renderStill({ ...options, out, remotionEntry: values["remotion-entry"], onArtifact }));
      console.log(JSON.stringify(result, null, 2));
    } finally {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
  } else {
  if (values.audio) throw new Error("--audio is only supported by rendrix preview");
  if (values.frame !== undefined) throw new Error("--frame is only supported by rendrix still and preview; use --frames with rendrix render");
  const { out: output, composition } = cliDestination(positionals, values, true, values["remotion-entry"]);
  if (positionals[0] !== "render" || positionals.length < 2 || positionals.length > 4 || output === "" || (output === undefined && !values["remotion-entry"])) throw new Error(usages["render"]);
  const frameRange = values.cuts === undefined ? videoRangeSelection(values) : await cliCutSelection(values.cuts, composition,
    values.frames !== undefined || values.start !== undefined || values.end !== undefined, "Render");
  const narrationFiles = values["narration-manifest"];
  let sourceNarration: RenderOptions["sourceNarration"];
  if (narrationFiles !== undefined) {
    if (narrationFiles.length !== 1) throw new Error("Pass --narration-manifest only once");
    if (!composition) throw new Error("Render --narration-manifest requires an explicit composition ID");
    if (values["audio-wav"] !== undefined || tracksFile !== undefined) {
      throw new Error("Choose only one of --audio-wav, --audio-tracks or --narration-manifest");
    }
    if (values.muted) throw new Error("--narration-manifest requires unmuted audio output");
    const file = narrationFiles[0]!;
    sourceNarration = readBatchNarrationManifest(await readBatchManifest(file, "--narration-manifest"),
      dirname(resolve(file))).find(entry => entry.id === composition);
    if (sourceNarration === undefined) throw new Error("No narration for render composition: " + composition);
  }
  const chapterManifest = values["chapter-manifest"];
  let manifestChapters: RenderOptions["sourceChapters"];
  if (chapterManifest !== undefined) {
    if (chapterManifest.length !== 1) throw new Error("Pass --chapter-manifest only once");
    if (chapterFiles.length || sourceChapterFiles.length) {
      throw new Error("Choose only one of --chapters, --source-chapters or --chapter-manifest");
    }
    if (!composition) throw new Error("Render --chapter-manifest requires an explicit composition ID");
    if (output !== undefined && !isMp4Output(output)) throw new Error("--chapter-manifest requires MP4 video output");
    manifestChapters = resolveBatchSourceChapters(await readBatchManifest(chapterManifest[0]!, "--chapter-manifest")).get(composition);
    if (manifestChapters === undefined) throw new Error("No chapters for render composition: " + composition);
  }
  const inputProps = await readExportInputProps(values, composition, "render");
  const chapters = chapterFiles[0] === undefined ? undefined : await readChapters(chapterFiles[0]);
  const sourceChapters = sourceChapterFiles[0] === undefined ? manifestChapters : await readChapters(sourceChapterFiles[0], "--source-chapters");
  const audioTracks = tracksFile === undefined ? undefined : await readAudioTracks(tracksFile);
  const controller = new AbortController();
  if (captionManifest !== undefined && (output === undefined || !isMp4Output(output))) {
    throw new Error("Render --caption-manifest requires an explicit MP4 video output filename");
  }
  let captionTracks: RenderOptions["captionTracks"];
  const cancel = () => controller.abort(new Error("Render cancelled"));
  const makeRenderOptions = (renderOut: string, codec = values.codec, onArtifact?: OnArtifact): RenderOptions => {
    const mediaImageFormat = values["image-format"];
    validateMediaImageFormat(mediaImageFormat, !!audioFormatForOutput(renderOut), "--image-format");
    if (renderOut && pixelFormat !== undefined && audioFormatForOutput(renderOut)) throw new Error("--pixel-format requires a video output");
    if (renderOut && pixelFormat !== undefined && isGifOutput(renderOut)) throw new Error("GIF uses a palette; use --transparent instead of --pixel-format");
    const hevc = codec === "h265" || values.encoder === "libx265";
    const av1 = codec === "av1" || values.encoder === "libaom-av1";
    let hevcPixelFormat: "yuv420p" | "yuv420p10le" | undefined;
    let av1PixelFormat: "yuv420p" | "yuv420p10le" | undefined;
    let avcChromaFormat: AvcChromaFormat | undefined;
    let proResPixelFormat: ProResPixelFormat | undefined;
    if (renderOut && pixelFormat !== undefined) {
      if (hevc) {
        if (pixelFormat !== "yuv420p" && pixelFormat !== "yuv420p10le") throw new Error("H.265 --pixel-format must be yuv420p or yuv420p10le (no alpha)");
        hevcPixelFormat = pixelFormat;
      } else if (av1) {
        if (pixelFormat !== "yuv420p" && pixelFormat !== "yuv420p10le") throw new Error("AV1 --pixel-format must be yuv420p or yuv420p10le (no alpha)");
        av1PixelFormat = pixelFormat;
      } else if (isMovOutput(renderOut)) {
        if (profile !== undefined || !isProResPixelFormat(pixelFormat)) {
          const selected = proResSettings(profile, transparent ?? false);
          if (pixelFormat !== selected.pixelFormat) throw new Error(`ProRes ${selected.profile} requires --pixel-format ${selected.pixelFormat}`);
        }
        if (isProResPixelFormat(pixelFormat)) proResPixelFormat = pixelFormat;
      } else if (pixelFormat === "yuv422p" || pixelFormat === "yuv444p") {
        if (codec !== undefined && codec !== "h264" && codec !== "h264-mkv") throw new Error("yuv422p or yuv444p requires H.264 MP4 or MKV");
        avcChromaFormat = pixelFormat;
      } else if (pixelFormat === "yuv420p10le") {
        throw new Error("--pixel-format yuv420p10le requires --codec h265 or av1 (or the matching encoder)");
      } else if (pixelFormat.endsWith("10le")) {
        throw new Error("10-bit --pixel-format requires a ProRes .mov output filename");
      }
    }
    if (codec !== undefined && !["wav", "mp3", "aac", "gif", "vp8", "vp9", "prores", "h264", "h264-mkv", "h264-ts", "h265", "av1"].includes(codec)) {
      throw new Error("--codec accepts wav, mp3, aac, gif, vp8, vp9, prores, h264, h264-mkv, h264-ts, h265 or av1; omit --codec to use the composition default when compatible with the output suffix");
    }
    let encoder = values.encoder as Encoder | undefined;
    if ((codec === "vp8" || codec === "vp9") && renderOut) {
      if (!isWebmOutput(renderOut)) throw new Error(`--codec ${codec} requires a .webm output filename`);
      const requested = codec === "vp8" ? "libvpx" : "libvpx-vp9";
      if (encoder !== undefined && encoder !== requested) throw new Error(`--codec ${codec} conflicts with --encoder ${encoder}`);
      encoder = requested;
    } else if (codec === "h264" && renderOut) {
      if (!isMp4Output(renderOut)) throw new Error("--codec h264 requires a .mp4 output filename");
      if (encoder !== undefined && !["auto", "libx264", "h264_amf", "h264_nvenc", "h264_qsv"].includes(encoder)) throw new Error(`--codec h264 conflicts with --encoder ${encoder}`);
      encoder ??= "libx264";
    } else if (codec === "h264-mkv" && renderOut) {
      if (!isMkvOutput(renderOut)) throw new Error("--codec h264-mkv requires a .mkv output filename");
      if (encoder !== undefined && encoder !== "libx264") throw new Error(`--codec h264-mkv conflicts with --encoder ${encoder}`);
      encoder = "libx264";
    } else if (codec === "h264-ts" && renderOut) {
      if (!isTsOutput(renderOut)) throw new Error("--codec h264-ts requires a .ts output filename");
      if (encoder !== undefined && encoder !== "libx264") throw new Error(`--codec h264-ts conflicts with --encoder ${encoder}`);
      encoder = "libx264";
    } else if (codec === "h265" && renderOut) {
      if (encoder !== undefined && encoder !== "libx265") throw new Error(`--codec h265 conflicts with --encoder ${encoder}`);
      encoder = "libx265";
    } else if (codec === "av1" && renderOut) {
      if (!isMp4Output(renderOut) && !isMkvOutput(renderOut) && !isWebmOutput(renderOut)) throw new Error("--codec av1 requires a .mp4, .mkv or .webm output filename");
      if (encoder !== undefined && encoder !== "libaom-av1") throw new Error(`--codec av1 conflicts with --encoder ${encoder}`);
      encoder = "libaom-av1";
    } else if (codec === "prores" && renderOut) {
      if (!isMovOutput(renderOut)) throw new Error("--codec prores requires a .mov output filename");
      if (encoder !== undefined && encoder !== "prores_ks") throw new Error(`--codec prores conflicts with --encoder ${encoder}`);
      encoder = "prores_ks";
    } else if (codec === "gif" && renderOut) {
      if (!isGifOutput(renderOut)) throw new Error("--codec gif requires a .gif output filename");
    } else if (codec && renderOut) {
      const format = audioFormatForOutput(renderOut);
      if (codec !== (format === "m4a" ? "aac" : format)) {
        throw new Error("--codec must match the audio output filename (.wav, .mp3, .aac or .m4a)");
      }
    }
    return { input: positionals[1], out: renderOut,
      ...(renderCaptions ? { captionTrack: { file: captionsFile!, language: embedCaptionsLanguage! } } : {}),
      ...(captionTracks === undefined ? {} : { captionTracks }),
      imageFormat: mediaImageFormat, reuseStaticFrames: values["reuse-static-frames"], scale, everyNthFrame: nth === undefined ? undefined : Number(nth), numberOfGifLoops: gifLoops === undefined ? undefined : Number(gifLoops), transparent, proResProfile: profile, proResPixelFormat, proResBitsPerMacroblock: proresBits === undefined ? undefined : Number(proresBits), hevcPixelFormat, avcChromaFormat, av1PixelFormat, av1Preset: values["av1-preset"] as Av1Preset | undefined, colorSpace: values["color-space"] as ColorSpace | undefined, signal: controller.signal, timeoutMs: values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]), metadataTimeoutMs, renderer: values.renderer as Renderer,
      remotionEntry: values["remotion-entry"], publicDir: values["public-dir"], assetMapFile, composition, inputProps,
      onProgress: values.progress ? event => reportFrameProgress(event, true) : undefined,
      onArtifact, overwrite, muted: values.muted, enforceAudioTrack: values["enforce-audio-track"], separateAudioTo: values["separate-audio-to"], audioBitrate: values["audio-bitrate"], sampleRate: sampleRate === undefined ? undefined : Number(sampleRate), audioCodec: values["audio-codec"] as VideoAudioCodec | undefined, crf: values.crf === undefined ? undefined : Number(values.crf), x264Preset: values["x264-preset"] as X264Preset | undefined, x265Preset: values["x265-preset"] as X265Preset | undefined, videoBitrate: values["video-bitrate"], encodingMaxRate: values["max-rate"], encodingBufferSize: values["buffer-size"], gopSize: gop === undefined ? undefined : Number(gop), metadata, chapters, sourceChapters, audioWav: values["audio-wav"], audioTracks, sourceNarration, encoder, fonts: values.font, rawFrames: values["raw-frames"], engine: values.engine, stills: values.stills, configOverrides, ...frameRange };
  };
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    if (captionManifest !== undefined) {
      captionTracks = (await readCaptionManifest(captionManifest, output!, controller.signal))
        .map(({ captionsFile: file, language = "und" }) => ({ file, language }));
    }
    const result = output ? await withCliArtifactDirectory(artifactDir, {
      files: [output, values["separate-audio-to"], values["raw-frames"]], folders: [values.stills],
    }, onArtifact => render(makeRenderOptions(output, values.codec, onArtifact))) : await renderWithDefaultOutput({
      input: positionals[1]!, composition, inputProps, publicDir: values["public-dir"], assetMapFile, signal: controller.signal, metadataTimeoutMs,
      codec: values.codec, encoder: values.encoder,
    }, makeRenderOptions, artifactDir);
    printExportResult(result, values.progress);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
  }
}

try { await main(Bun.argv.slice(2)); }
catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
