import { lstat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { replaceAudio, validateAudioEdits } from "./replace-audio";
import { extractAudio, listAudioTracks } from "./extract-audio";
import { getSilentParts } from "./silent-parts";
import { addMp4Audio, addMp4Captions, addMp4CaptionTracks, removeMp4Audio, removeMp4Captions, setDefaultMp4Audio, setDefaultMp4Caption, setMp4Chapters, validateMp4CaptionTracks, type TimedMp4Chapter } from "./set-mp4-chapters";
import { readChapterArray } from "./cli-chapters";
import { extractMp4Captions, listMp4CaptionTracks } from "./extract-mp4-captions";
import { writePlainWebVtt } from "./webvtt-text";
import { extractMp4Chapters } from "./extract-mp4-chapters";
import { readBatchCompositionCaptions } from "./render-mp4-captions";

export const replaceAudioUsage = "Usage: rendrix replace-audio INPUT.mp4 (--audio-wav REPLACEMENT.wav | --audio-mp3 REPLACEMENT.mp3 | --audio-m4a REPLACEMENT.m4a) --out OUTPUT.mp4 [--pad-shorter | --at SECONDS [--until SECONDS] | --chapter N] [--audio-stream-index N | --language TAG] [--timeout-ms N] [--force]\n       rendrix replace-audio INPUT.mp4 --edits EDITS.json --out OUTPUT.mp4 [--audio-stream-index N | --language TAG] [--timeout-ms N] [--force]";
export const extractAudioUsage = "Usage: rendrix extract-audio INPUT --out OUTPUT [--chapter N | --at SECONDS --until SECONDS] [--audio-stream-index N | --language TAG] [--timeout-ms N] [--force]\n       rendrix extract-audio INPUT --list [--timeout-ms N]";
export const extractChaptersUsage = "Usage: rendrix extract-chapters INPUT.mp4 [--timeout-ms N]";
export const extractCaptionsUsage = "Usage: rendrix extract-captions INPUT.mp4 [--list | [--track N | --language TAG] [--chapter N | --at SECONDS --until SECONDS] [--format srt|vtt|json]] [--timeout-ms N]";
export const addAudioUsage = "Usage: rendrix add-audio INPUT.mp4 --audio-m4a TRACK.m4a --out OUTPUT.mp4 [--language jpn] [--name NAME] [--timeout-ms N] [--force]";
export const addCaptionsUsage = "Usage: rendrix add-captions INPUT.mp4 (--captions FILE.srt|FILE.vtt [--language jpn] [--offset-ms=N] | --caption-manifest TRACKS.json) --out OUTPUT.mp4 [--append | --replace-track N | --replace-language TAG] [--timeout-ms N] [--force]";
export const removeAudioUsage = "Usage: rendrix remove-audio INPUT.mp4 (--track N | --language TAG | --all) --out OUTPUT.mp4 [--timeout-ms N] [--force]";
export const removeCaptionsUsage = "Usage: rendrix remove-captions INPUT.mp4 (--track N | --language TAG | --all) --out OUTPUT.mp4 [--timeout-ms N] [--force]";
export const defaultCaptionUsage = "Usage: rendrix set-default-caption INPUT.mp4 (--track N | --language TAG) --out OUTPUT.mp4 [--timeout-ms N] [--force]";
export const defaultAudioUsage = "Usage: rendrix set-default-audio INPUT.mp4 (--track N | --language TAG) --out OUTPUT.mp4 [--timeout-ms N] [--force]";
export const setChaptersUsage = "Usage: rendrix set-chapters INPUT.mp4 --chapters CHAPTERS.json --out OUTPUT.mp4 [--timeout-ms N] [--force]";
export const silentPartsUsage = "Usage: rendrix silent-parts INPUT [--chapter N | --at SEC --until SEC] [--threshold-db N] [--min-duration SECONDS] [--audio-stream-index N | --language TAG] [--timeout-ms N]";

const sharedOptions = { "audio-stream-index": { type: "string" }, "timeout-ms": { type: "string" } } as const;
const decimal = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/u;

function local(value: string, label = "Audio commands", base = process.cwd()) {
  if (!value || value.includes("://") || value.includes("\0") || value.startsWith("//") || value.startsWith("\\\\")) {
    throw new Error(label + " require local file paths");
  }
  return resolve(base, value);
}

function numberFlag(value: string | undefined, flag: string, integer = false) {
  if (value === undefined) return;
  const number = Number(value);
  if (!(integer ? /^\d+$/u : decimal).test(value) || !Number.isFinite(number) ||
      (integer && !Number.isSafeInteger(number))) {
    throw new Error(flag + (integer ? " requires a nonnegative integer" : " requires a finite decimal"));
  }
  return number;
}

function millisecondFlag(value: string | undefined, flag: string) {
  if (value === undefined) return undefined;
  if (!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/u.test(value) || !Number.isSafeInteger(Math.round(Number(value) * 1000))) {
    throw new Error(flag + " requires nonnegative seconds with at most three decimal places");
  }
  return Math.round(Number(value) * 1000);
}

function checkInput(positionals: string[], tokens: readonly { kind: string; name?: string }[], usage: string, label?: string) {
  if (positionals.length !== 1) throw new Error(usage);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || token.name === undefined) continue;
    if (seen.has(token.name)) throw new Error("Pass --" + token.name + " only once");
    seen.add(token.name);
  }
  return local(positionals[0]!, label);
}

async function withCancellation(label: string, run: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error(label + " cancelled"));
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try { await run(controller.signal); }
  finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

export async function extractAudioCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { ...sharedOptions, list: { type: "boolean" }, language: { type: "string", multiple: true }, chapter: { type: "string" }, at: { type: "string" }, until: { type: "string" }, out: { type: "string" }, force: { type: "boolean" } } });
  const videoSource = checkInput(positionals, tokens, extractAudioUsage);
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  if (values.list) {
    if (values.out !== undefined || values["audio-stream-index"] !== undefined || values.language !== undefined ||
        values.chapter !== undefined || values.at !== undefined || values.until !== undefined || values.force !== undefined) {
      throw new Error("--list accepts only the input path and --timeout-ms");
    }
    await withCancellation("extract-audio --list", async signal => {
      console.log(JSON.stringify({ tracks: await listAudioTracks(videoSource, timeoutMs, signal) }));
    });
    return;
  }
  if (values.out === undefined) throw new Error(extractAudioUsage);
  const audioOutput = local(values.out);
  const audioStreamIndex = numberFlag(values["audio-stream-index"], "--audio-stream-index", true);
  const languages = values.language ?? [];
  if (languages.length > 1) throw new Error("Pass --language only once");
  const audioLanguage = languages[0]?.toLowerCase();
  if (audioStreamIndex !== undefined && audioLanguage !== undefined) throw new Error("--audio-stream-index and --language cannot be combined");
  const chapter = numberFlag(values.chapter, "--chapter", true);
  const startMs = millisecondFlag(values.at, "--at"), endMs = millisecondFlag(values.until, "--until");
  await withCancellation("extract-audio", async signal => {
    await extractAudio({ videoSource, audioOutput, audioStreamIndex, audioLanguage, chapter, startMs, endMs, timeoutMs, force: values.force, signal });
    console.log(JSON.stringify({ out: audioOutput, ...(audioLanguage === undefined ? { audioStreamIndex: audioStreamIndex ?? 0 } : { audioLanguage }), chapter, startMs, endMs }));
  });
}

export async function replaceAudioCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { "audio-wav": { type: "string" }, "audio-mp3": { type: "string" }, "audio-m4a": { type: "string" }, out: { type: "string" }, "pad-shorter": { type: "boolean" },
      at: { type: "string" }, until: { type: "string" }, chapter: { type: "string" }, edits: { type: "string" }, ...sharedOptions, language: { type: "string", multiple: true }, force: { type: "boolean" } } });
  const videoSource = checkInput(positionals, tokens, replaceAudioUsage);
  const wav = values["audio-wav"], mp3 = values["audio-mp3"], m4a = values["audio-m4a"], manifest = values.edits;
  const singleInputs = [wav, mp3, m4a].filter(x => x !== undefined).length;
  if (values.out === undefined) throw new Error(replaceAudioUsage);
  const chapter = numberFlag(values.chapter, "--chapter", true);
  if (chapter !== undefined && (chapter < 1 || chapter > 64)) throw new Error("--chapter must be a one-based integer from 1 to 64");
  if (chapter !== undefined && (manifest !== undefined || values.at !== undefined || values.until !== undefined || values["pad-shorter"] !== undefined)) {
    throw new Error("--chapter cannot be combined with --edits, --at, --until or --pad-shorter");
  }
  if (manifest !== undefined && (singleInputs || values.at !== undefined || values.until !== undefined || values["pad-shorter"] !== undefined)) {
    throw new Error("--edits cannot be combined with --audio-wav, --audio-mp3, --audio-m4a, --at, --until or --pad-shorter");
  }
  if (manifest === undefined && singleInputs !== 1) throw new Error(replaceAudioUsage);
  const outputLocation = local(values.out);
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  const audioStreamIndex = numberFlag(values["audio-stream-index"], "--audio-stream-index", true);
  const languages = values.language ?? [];
  if (languages.length > 1) throw new Error("Pass --language only once");
  const audioLanguage = languages[0];
  if (audioStreamIndex !== undefined && audioLanguage !== undefined) throw new Error("--audio-stream-index and --language cannot be combined");
  const atSeconds = numberFlag(values.at, "--at");
  const endSeconds = numberFlag(values.until, "--until");
  await withCancellation("replace-audio", async signal => {
    const common = { videoSource, outputLocation, audioStreamIndex, audioLanguage, timeoutMs, force: values.force, signal };
    if (manifest !== undefined) {
      const path = local(manifest), base = dirname(path), limit = 65_536;
      const stat = await lstat(path, { bigint: true });
      if (!stat.isFile() || stat.size > limit) throw new Error("--edits requires a regular JSON file up to 64 KiB");
      const out = await lstat(outputLocation, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (out?.dev === stat.dev && out.ino === stat.ino) throw new Error("Output must not replace the edits manifest");
      const bytes = await Bun.file(path).slice(0, limit + 1).bytes();
      if (bytes.length > limit) throw new Error("--edits JSON exceeds 64 KiB");
      const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      validateAudioEdits(data);
      const edits = data.map(({ audioWav, audioMp3, audioM4a, ...target }) => audioWav !== undefined
        ? { ...target, audioWav: local(audioWav, "Audio edits", base) }
        : audioMp3 !== undefined ? { ...target, audioMp3: local(audioMp3, "Audio edits", base) }
        : { ...target, audioM4a: local(audioM4a!, "Audio edits", base) });
      console.log(JSON.stringify(await replaceAudio({ ...common, edits })));
      return;
    }
    const replacement = wav !== undefined ? { audioWav: local(wav) }
      : mp3 !== undefined ? { audioMp3: local(mp3) } : { audioM4a: local(m4a!) };
    if (chapter !== undefined) {
      console.log(JSON.stringify(await replaceAudio({ ...common, ...replacement, chapter })));
      return;
    }
    console.log(JSON.stringify(await replaceAudio({ ...common, ...replacement, padShorter: values["pad-shorter"], atSeconds, endSeconds })));
  });
}

export async function extractChaptersCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { "timeout-ms": { type: "string" } } });
  const input = checkInput(positionals, tokens, extractChaptersUsage, "Chapter commands");
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation("extract-chapters", async signal => {
    console.log(JSON.stringify(await extractMp4Chapters({ input, timeoutMs, signal }), null, 2));
  });
}

export async function setChaptersCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { chapters: { type: "string" }, out: { type: "string" }, "timeout-ms": { type: "string" }, force: { type: "boolean" } } });
  const input = checkInput(positionals, tokens, setChaptersUsage, "Chapter commands");
  if (values.out === undefined || values.chapters === undefined) throw new Error(setChaptersUsage);
  const outputLocation = local(values.out, "Chapter commands");
  const chapters = await readChapterArray(values.chapters) as readonly TimedMp4Chapter[];
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation("set-chapters", async signal => {
    console.log(JSON.stringify(await setMp4Chapters({ input, chapters, outputLocation, timeoutMs, force: values.force, signal })));
  });
}

export async function extractCaptionsCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { list: { type: "boolean" }, track: { type: "string" }, language: { type: "string" }, chapter: { type: "string" }, format: { type: "string" },
      at: { type: "string" }, until: { type: "string" },
      "timeout-ms": { type: "string" } } });
  const input = checkInput(positionals, tokens, extractCaptionsUsage, "Caption commands");
  if (values.list && (values.track !== undefined || values.language !== undefined || values.chapter !== undefined || values.format !== undefined ||
      values.at !== undefined || values.until !== undefined)) {
    throw new Error("--list does not accept --track, --language, --chapter, --at, --until or --format");
  }
  if (values.language !== undefined && values.track !== undefined) throw new Error("--language and --track cannot be combined");
  const track = numberFlag(values.track, "--track", true);
  const chapter = numberFlag(values.chapter, "--chapter", true);
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  const startMs = millisecondFlag(values.at, "--at"), endMs = millisecondFlag(values.until, "--until");
  const format = values.format ?? "srt";
  if (format !== "srt" && format !== "vtt" && format !== "json") throw new Error("--format must be srt, vtt or json");
  await withCancellation("extract-captions", async signal => {
    if (values.list) console.log(JSON.stringify({ tracks: await listMp4CaptionTracks({ input, timeoutMs, signal }) }, null, 2));
    else {
      const result = await extractMp4Captions({ input, track, language: values.language, chapter, startMs, endMs, timeoutMs, signal });
      if (format === "json") console.log(JSON.stringify({ track: result.track, cues: result.cues }, null, 2));
      else process.stdout.write(format === "vtt" ? writePlainWebVtt(result.cues) : result.srt);
    }
  });
}

async function readCaptionManifestFile(file: string, outputLocation: string | undefined, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const manifest = local(file, "Caption manifest"), limit = 65_536;
  const output = outputLocation === undefined ? undefined : local(outputLocation, "Caption manifest");
  if (manifest === output) throw new Error("Output must differ from the caption manifest");
  const current = await lstat(manifest, { bigint: true });
  if (!current.isFile() || current.size > limit) throw new Error("Caption manifest must be a regular JSON file up to 64 KiB");
  const out = output === undefined ? null : await lstat(output, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (out?.dev === current.dev && out.ino === current.ino) throw new Error("Output must differ from the caption manifest");
  const bytes = await Bun.file(manifest).slice(0, limit + 1).bytes();
  if (bytes.length > limit) throw new Error("Caption manifest exceeds 64 KiB");
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  signal?.throwIfAborted();
  return { data, baseDir: dirname(manifest) };
}

function resolveCaptionManifestTracks(data: unknown, baseDir: string) {
  validateMp4CaptionTracks(data);
  return data.map(({ captionsFile, language }) => ({
    captionsFile: local(captionsFile, "Caption manifest", baseDir), language,
  }));
}

export async function readCaptionManifest(file: string, outputLocation: string | undefined, signal?: AbortSignal) {
  const { data, baseDir } = await readCaptionManifestFile(file, outputLocation, signal);
  return resolveCaptionManifestTracks(data, baseDir);
}

export async function readPreviewCaptionManifest(file: string, outputLocation: string | undefined,
  compositionId?: string, signal?: AbortSignal) {
  const { data, baseDir } = await readCaptionManifestFile(file, outputLocation, signal);
  // If the file declares composition sets, validate the complete batch schema.
  // Do not fall back to the flat schema for malformed or mixed declarations.
  if (Array.isArray(data) && data.some(item => item && typeof item === "object" &&
      (Object.hasOwn(item, "id") || Object.hasOwn(item, "tracks")))) {
    const sets = readBatchCompositionCaptions(data, baseDir);
    if (!compositionId) throw new Error("Preview batch caption manifest requires an explicit composition ID");
    const set = sets.find(entry => entry.id === compositionId);
    if (!set) throw new Error("No caption set for preview composition: " + compositionId);
    return set.tracks.map(({ file: captionsFile, language }) => ({ captionsFile, language }));
  }
  return resolveCaptionManifestTracks(data, baseDir);
}

export async function addCaptionsCli(args: string[]) {
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!, next = args[i + 1];
    if (flag === "--") { normalized.push(...args.slice(i)); break; }
    if (flag === "--offset-ms" && next !== undefined && /^-\d+$/u.test(next)) {
      normalized.push(flag + "=" + next);
      i++;
    } else normalized.push(flag);
  }
  const { values, positionals, tokens } = parseArgs({ args: normalized, allowPositionals: true, strict: true, tokens: true,
    options: { captions: { type: "string" }, "caption-manifest": { type: "string" }, out: { type: "string" },
      language: { type: "string" }, "offset-ms": { type: "string" }, append: { type: "boolean" }, "replace-track": { type: "string" }, "replace-language": { type: "string", multiple: true }, "timeout-ms": { type: "string" }, force: { type: "boolean" } } });
  const input = checkInput(positionals, tokens, addCaptionsUsage, "Caption commands");
  const single = values.captions, list = values["caption-manifest"];
  if (values.out === undefined || (single === undefined && list === undefined)) throw new Error(addCaptionsUsage);
  const offset = values["offset-ms"];
  if (list !== undefined && (single !== undefined || values.language !== undefined || offset !== undefined)) {
    throw new Error("--caption-manifest cannot be combined with --captions, --language or --offset-ms");
  }
  if (offset !== undefined && !/^[+-]?\d+$/u.test(offset)) throw new Error("--offset-ms requires integer milliseconds");
  const offsetMs = offset === undefined ? undefined : Number(offset);
  const replaceTrack = numberFlag(values["replace-track"], "--replace-track", true);
  const replacementLanguages = values["replace-language"] ?? [];
  if (replacementLanguages.length > 1) throw new Error("Pass --replace-language only once");
  const replaceLanguage = replacementLanguages[0];
  if ((replaceTrack !== undefined || replaceLanguage !== undefined) && (values.append || list !== undefined)) {
    throw new Error("A subtitle replacement requires one --captions file and cannot be combined with --append");
  }
  const outputLocation = local(values.out, "Caption commands");
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation("add-captions", async signal => {
    const common = { input, outputLocation, append: values.append, timeoutMs, force: values.force, signal };
    if (list !== undefined) {
      const tracks = await readCaptionManifest(list, outputLocation, signal);
      console.log(JSON.stringify(await addMp4CaptionTracks({ ...common, tracks })));
      return;
    }
    console.log(JSON.stringify(await addMp4Captions({ ...common,
      captionsFile: local(single!, "Caption commands"), language: values.language, replaceTrack, replaceLanguage, offsetMs })));
  });
}

export function removeCaptionsCli(args: string[]) { return removeTrackCli(args, "captions"); }
export function removeAudioCli(args: string[]) { return removeTrackCli(args, "audio"); }

async function removeTrackCli(args: string[], kind: "captions" | "audio") {
  const usage = kind === "audio" ? removeAudioUsage : removeCaptionsUsage;
  const remove = kind === "audio" ? removeMp4Audio : removeMp4Captions;
  const operation = "remove-" + kind;
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { track: { type: "string" }, language: { type: "string", multiple: true }, all: { type: "boolean" }, out: { type: "string" },
      "timeout-ms": { type: "string" }, force: { type: "boolean" } } });
  const input = checkInput(positionals, tokens, usage, operation);
  const languages = values.language ?? [];
  if (languages.length > 1) throw new Error("Pass --language only once");
  if (values.out === undefined || Number(Boolean(values.all)) + Number(values.track !== undefined) + languages.length !== 1) {
    throw new Error(usage);
  }
  const selector = languages[0] !== undefined ? { language: languages[0] }
    : { track: values.all ? "all" as const : numberFlag(values.track, "--track", true)! };
  const outputLocation = local(values.out, operation);
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation(operation, async signal => {
    console.log(JSON.stringify(await remove({ input, outputLocation, ...selector, timeoutMs, force: values.force, signal })));
  });
}

export async function addAudioCli(args: string[]) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { "audio-m4a": { type: "string" }, out: { type: "string" }, language: { type: "string" },
      name: { type: "string" }, "timeout-ms": { type: "string" }, force: { type: "boolean" } } });
  const input = checkInput(positionals, tokens, addAudioUsage, "MP4 audio commands");
  if (!values.out || !values["audio-m4a"]) throw new Error(addAudioUsage);
  const outputLocation = local(values.out, "MP4 audio commands");
  const audioFile = local(values["audio-m4a"], "MP4 audio commands");
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation("add-audio", async signal => {
    console.log(JSON.stringify(await addMp4Audio({ input, outputLocation, audioFile,
      language: values.language, name: values.name, timeoutMs, force: values.force, signal })));
  });
}

export function defaultCaptionCli(args: string[]) { return defaultTrackCli(args, "caption"); }
export function defaultAudioCli(args: string[]) { return defaultTrackCli(args, "audio"); }

async function defaultTrackCli(args: string[], kind: "caption" | "audio") {
  const usage = kind === "audio" ? defaultAudioUsage : defaultCaptionUsage;
  const chooseDefault = kind === "audio" ? setDefaultMp4Audio : setDefaultMp4Caption;
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, strict: true, tokens: true,
    options: { track: { type: "string" }, language: { type: "string", multiple: true }, out: { type: "string" }, "timeout-ms": { type: "string" }, force: { type: "boolean" } } });
  const input = checkInput(positionals, tokens, usage, "MP4 track commands");
  const languages = values.language ?? [];
  if (languages.length > 1) throw new Error("Pass --language only once");
  const language = languages[0];
  if ((values.track === undefined) === (language === undefined) || values.out === undefined) throw new Error(usage);
  const selector = language === undefined ? { track: numberFlag(values.track, "--track", true)! } : { language };
  const outputLocation = local(values.out, "MP4 track commands");
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  await withCancellation("set-default-" + kind, async signal => {
    console.log(JSON.stringify(await chooseDefault({ input, outputLocation, ...selector, timeoutMs, force: values.force, signal })));
  });
}

export async function silentPartsCli(args: string[]) {
  // parseArgs treats a separate negative decimal as another flag; accept both
  // "--threshold-db -35" and "--threshold-db=-35" before the end of options.
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!, next = args[i + 1];
    if (arg === "--") { normalized.push(...args.slice(i)); break; }
    if (arg === "--threshold-db" && next?.startsWith("-") && decimal.test(next)) {
      normalized.push(arg + "=" + next);
      i++;
    } else normalized.push(arg);
  }
  const { values, positionals, tokens } = parseArgs({ args: normalized, allowPositionals: true, strict: true, tokens: true,
    options: { ...sharedOptions, language: { type: "string" }, chapter: { type: "string" }, at: { type: "string" }, until: { type: "string" }, "threshold-db": { type: "string" }, "min-duration": { type: "string" } } });
  const src = checkInput(positionals, tokens, silentPartsUsage);
  const audioStreamIndex = numberFlag(values["audio-stream-index"], "--audio-stream-index", true);
  const audioLanguage = values.language;
  if (audioStreamIndex !== undefined && audioLanguage !== undefined) throw new Error("--audio-stream-index and --language cannot be combined");
  const timeoutMs = numberFlag(values["timeout-ms"], "--timeout-ms", true);
  const noiseThresholdInDecibels = numberFlag(values["threshold-db"], "--threshold-db");
  const minDurationInSeconds = numberFlag(values["min-duration"], "--min-duration");
  await withCancellation("silent-parts", async signal => {
    const chapter = numberFlag(values.chapter, "--chapter", true);
    const startMs = millisecondFlag(values.at, "--at"), endMs = millisecondFlag(values.until, "--until");
    const result = await getSilentParts({ src, audioStreamIndex, audioLanguage, timeoutMs, noiseThresholdInDecibels, minDurationInSeconds, chapter, startMs, endMs, signal });
    console.log(JSON.stringify(result));
  });
}
