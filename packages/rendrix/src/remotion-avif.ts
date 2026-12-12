import { closeSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { maxAnimatedDecodedBytes, maxAnimatedDimension, maxAnimatedFrames, type AnimatedTimeline } from "./remotion-apng";

export const maxAvifInputBytes = 16 * 1024 * 1024;
const alphaType = Buffer.from("urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0", "ascii");
const identityMatrix = Buffer.from("000100000000000000000000000000000001000000000000000000000000000040000000", "hex");
const testedColor = Buffer.from("6e636c780001000d000680", "hex"); // nclx 1/13/6, full range
const prefix = "AnimatedImage: AVIF ";
const invalid = (reason: string) => new Error(prefix + reason);
type Box = { type: string; body: Buffer };

function boxes(bytes: Buffer): Box[] {
  const result: Box[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length || result.length >= 4096) throw invalid("invalid or too many container boxes");
    const size = bytes.readUInt32BE(at);
    if (size < 8 || at + size > bytes.length) throw invalid("truncated or unsupported container box");
    result.push({ type: bytes.toString("latin1", at + 4, at + 8), body: bytes.subarray(at + 8, at + size) });
    at += size;
  }
  return result;
}

function only(entries: Box[], type: string, optional = false) {
  const matches = entries.filter(entry => entry.type === type);
  if (matches.length > 1 || (!optional && matches.length !== 1)) throw invalid("missing or duplicate " + type + " box");
  return matches[0]?.body;
}

export function looksLikeAvif(bytes: Buffer) {
  if (bytes.length < 16 || bytes.toString("latin1", 4, 8) !== "ftyp") return false;
  const size = bytes.readUInt32BE(0);
  if (size < 16 || size > bytes.length || size % 4) return false;
  for (let i = 8; i + 4 <= size; i += 4) {
    if (i === 12) continue; // minor version is not a brand
    const brand = bytes.toString("latin1", i, i + 4);
    if (brand === "avis" || brand === "avif") return true;
  }
  return false;
}

/** Read declared AVIF dimensions, not the validity of the compressed pixels. */
export function inspectAvifDimensions(bytes: Buffer): { width: number; height: number } {
  return inspectImageDimensions(bytes, false);
}

function inspectImageDimensions(bytes: Buffer, opaqueStill: boolean): { width: number; height: number } {
  if (bytes.length > maxAvifInputBytes || !looksLikeAvif(bytes)) throw invalid("requires bounded local AVIF metadata");
  const top = boxes(bytes);
  const ftyp = only(top, "ftyp")!;
  for (let i = 0; i + 4 <= ftyp.length; i += 4) {
    if (i !== 4 && ftyp.toString("latin1", i, i + 4) === "avis") {
      if (opaqueStill) throw invalid("use AnimatedImage for AVIF sequences");
      const { color } = inspectAvif(bytes, maxAnimatedDecodedBytes);
      return { width: color.width, height: color.height };
    }
  }
  if (top.some(box => box.type === "moov" || box.type === "moof")) throw invalid("unsupported static AVIF track layout");
  const meta = only(top, "meta")!;
  if (meta.length < 4 || meta.readUInt32BE(0) !== 0) throw invalid("unsupported static AVIF metadata version");
  const entries = boxes(meta.subarray(4));
  const pitm = only(entries, "pitm")!;
  if (pitm.length < 6 || pitm.readUIntBE(1, 3) !== 0 ||
      !((pitm[0] === 0 && pitm.length === 6) || (pitm[0] === 1 && pitm.length === 8))) {
    throw invalid("invalid primary image item");
  }
  const id = pitm[0] === 0 ? pitm.readUInt16BE(4) : pitm.readUInt32BE(4);
  if (!id) throw invalid("invalid primary image item");
  const info = only(entries, "iinf")!;
  const countBytes = info[0] === 0 ? 2 : info[0] === 1 ? 4 : 0;
  if (!countBytes || info.length < 4 + countBytes || info.readUIntBE(1, 3) !== 0) {
    throw invalid("invalid image item information");
  }
  const descriptions = boxes(info.subarray(4 + countBytes));
  if (descriptions.length !== info.readUIntBE(4, countBytes)) throw invalid("invalid image item count");
  if (opaqueStill && descriptions.length !== 1) {
    throw invalid("Img supports only a single opaque AV1 item, without auxiliaries or thumbnails");
  }
  const primary = descriptions.flatMap(({ type, body }) => {
    const width = body[0] === 2 ? 2 : body[0] === 3 ? 4 : 0;
    if (type !== "infe" || !width || body.length < 11 + width) throw invalid("unsupported image item description");
    return body.readUIntBE(4, width) === id ? [body.subarray(4 + width)] : [];
  });
  if (primary.length !== 1 || primary[0]!.readUInt16BE(0) !== 0 || primary[0]!.toString("latin1", 2, 6) !== "av01") {
    throw invalid("static AVIF requires a direct AV1 primary image item");
  }

  const propertyBoxes = boxes(only(entries, "iprp")!);
  const properties = boxes(only(propertyBoxes, "ipco")!);
  const associated: Box[] = [];
  const seen = new Set<number>();
  for (const box of propertyBoxes) {
    if (box.type !== "ipma") continue;
    const b = box.body;
    if (b.length < 8 || (b[0] !== 0 && b[0] !== 1) || b.readUIntBE(1, 3) > 1) {
      throw invalid("invalid image property associations");
    }
    const idBytes = b[0] === 0 ? 2 : 4, indexBytes = b[3] === 0 ? 1 : 2;
    const count = b.readUInt32BE(4);
    if (count > descriptions.length) throw invalid("invalid image property association count");
    const mask = indexBytes === 1 ? 0x7f : 0x7fff;
    let at = 8;
    const itemIds = new Set<number>();
    for (let n = 0; n < count; n++) {
      if (at + idBytes + 1 > b.length) throw invalid("truncated image property associations");
      const item = b.readUIntBE(at, idBytes);
      if (!item || itemIds.has(item)) throw invalid("invalid or duplicate image item association");
      itemIds.add(item);
      const length = b[at + idBytes]!;
      at += idBytes + 1;
      if (at + length * indexBytes > b.length) throw invalid("truncated image property list");
      for (let j = 0; j < length; j++, at += indexBytes) {
        const value = b.readUIntBE(at, indexBytes);
        const index = value & mask; // The high bit flags an essential property.
        if (!index && value === 0) continue;
        const property = properties[index - 1];
        if (!property) throw invalid("image property association out of bounds");
        if (item !== id) continue;
        if (seen.has(index)) throw invalid("duplicate primary image property association");
        seen.add(index);
        if (["irot", "imir", "clap", "pasp", "lsel", "a1lx", "a1op", "auxC"].includes(property.type) ||
            ((value & ~mask) !== 0 && !["ispe", "av1C", "pixi", "colr", "clli", "mdcv"].includes(property.type))) {
          throw invalid("transformed, layered or unsupported primary image properties");
        }
        associated.push(property);
      }
    }
    if (at !== b.length) throw invalid("invalid image property association length");
  }
  const config = only(associated, "av1C")!;
  if (config.length < 4 || config[0] !== 0x81) throw invalid("invalid AV1 image configuration");
  const spatial = only(associated, "ispe")!;
  if (spatial.length !== 12 || spatial.readUInt32BE(0) !== 0) throw invalid("invalid image spatial extent");
  const width = spatial.readUInt32BE(4), height = spatial.readUInt32BE(8);
  if (!width || !height || width > 0x7fffffff || height > 0x7fffffff) throw invalid("invalid primary image dimensions");
  return { width, height };
}

function timescale(header: Buffer) {
  const offset = header[0] === 0 ? 12 : header[0] === 1 ? 20 : -1;
  if (offset < 0 || header.length < offset + 4) throw invalid("invalid media clock header");
  const value = header.readUInt32BE(offset);
  if (!value) throw invalid("missing media timescale");
  return value;
}

function microseconds(ticks: bigint, scale: number) {
  const value = ticks * 1_000_000n;
  const denominator = BigInt(scale);
  if (value % denominator || value / denominator > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw invalid("requires frame times representable in whole microseconds");
  }
  return Number(value / denominator);
}

function validateEdit(entries: Box[], movieScale: number, duration: number) {
  const edits = only(entries, "edts", true);
  if (!edits) return;
  const elst = only(boxes(edits), "elst")!;
  if (elst.length < 8 || (elst[0] !== 0 && elst[0] !== 1) ||
      elst.readUIntBE(1, 3) > 1 || elst.readUInt32BE(4) !== 1) {
    throw invalid("edited animation timelines are unsupported");
  }
  const wide = elst[0] === 1;
  if (elst.length !== (wide ? 28 : 20)) throw invalid("invalid edit-list size");
  const segment = wide ? elst.readBigUInt64BE(8) : BigInt(elst.readUInt32BE(8));
  const start = wide ? elst.readBigInt64BE(16) : BigInt(elst.readInt32BE(12));
  const rate = elst.readUInt32BE(wide ? 24 : 16);
  // Accept the canonical full-duration repeat edit, but not an offset or trim.
  if (start !== 0n || rate !== 0x10000 || microseconds(segment, movieScale) !== duration) {
    throw invalid("edited animation timelines are unsupported");
  }
}

type Track = { id: number; width: number; height: number; ends: number[]; alphaOf?: number };
export type AvifLayout = { color: Track; alpha?: Track };

function inspectTrack(bytes: Buffer, movieScale: number): Track {
  const entries = boxes(bytes);
  const tkhd = only(entries, "tkhd")!;
  const matrix = tkhd[0] === 0 ? 40 : tkhd[0] === 1 ? 52 : -1;
  if (matrix < 0 || tkhd.length < matrix + 44 || !tkhd.subarray(matrix, matrix + 36).equals(identityMatrix)) {
    throw invalid("transformed picture tracks are unsupported");
  }
  const id = tkhd.readUInt32BE(tkhd[0] === 0 ? 12 : 20);
  if (!id) throw invalid("invalid picture track ID");
  const media = boxes(only(entries, "mdia")!);
  const scale = timescale(only(media, "mdhd")!);
  const role = only(media, "hdlr")!.toString("latin1", 8, 12);
  if (role !== "pict" && role !== "auxv") throw invalid("only picture and auxiliary alpha tracks are supported");
  const info = boxes(only(media, "minf")!);
  const ref = only(boxes(only(info, "dinf")!), "dref")!;
  if (ref.length < 8 || ref.readUInt32BE(0) !== 0 || ref.readUInt32BE(4) !== 1) throw invalid("invalid media data reference");
  const urls = boxes(ref.subarray(8));
  if (urls.length !== 1 || urls[0]?.type !== "url " || urls[0].body.length !== 4 || urls[0].body.readUInt32BE() !== 1) {
    throw invalid("external media data references are unsupported");
  }
  const tables = boxes(only(info, "stbl")!);
  if (tables.some(x => x.type === "ctts")) throw invalid("reordered picture timelines are unsupported");
  const description = only(tables, "stsd")!;
  if (description.length < 8 || description.readUInt32BE(0) !== 0 || description.readUInt32BE(4) !== 1) {
    throw invalid("expected one AV1 picture sample description");
  }
  const samples = boxes(description.subarray(8));
  if (samples.length !== 1 || samples[0]?.type !== "av01" || samples[0].body.length < 78 ||
      samples[0].body.readUInt16BE(6) !== 1) throw invalid("unsupported AV1 picture sample description");
  const picture = samples[0].body;
  const width = picture.readUInt16BE(24), height = picture.readUInt16BE(26);
  if (width < 1 || height < 1 || width > maxAnimatedDimension || height > maxAnimatedDimension ||
      tkhd.readUInt32BE(matrix + 36) !== width * 65536 || tkhd.readUInt32BE(matrix + 40) !== height * 65536) {
    throw invalid("picture dimensions must match the canvas and be within 2048×2048");
  }
  const properties = boxes(picture.subarray(78));
  if (properties.some(x => ["clap", "pasp", "irot", "imir"].includes(x.type))) throw invalid("cropped or transformed pictures are unsupported");
  const refs = only(entries, "tref", true);
  let alphaOf: number | undefined;
  if (role === "auxv") {
    const links = refs ? boxes(refs) : [];
    const directive = only(properties, "auxi")!;
    if (links.length !== 1 || links[0]?.type !== "auxl" || links[0].body.length !== 4 ||
        directive.length !== 4 + alphaType.length || directive.readUInt32BE(0) ||
        !directive.subarray(4).equals(alphaType)) throw invalid("unsupported auxiliary alpha relationship");
    alphaOf = links[0].body.readUInt32BE();
    if (!alphaOf || alphaOf === id) throw invalid("invalid alpha track reference");
  } else if (refs || only(properties, "auxi", true) || !only(properties, "colr")!.equals(testedColor)) {
    throw invalid("requires an untransformed full-range SDR color track without extra track references");
  }
  const sizes = only(tables, "stsz")!;
  if (sizes.length < 12 || sizes.readUInt32BE(0) !== 0) throw invalid("invalid picture sample sizes");
  const count = sizes.readUInt32BE(8);
  const sampleSize = sizes.readUInt32BE(4);
  if (count < 2 || count > maxAnimatedFrames || sizes.length !== (sampleSize ? 12 : 12 + count * 4)) {
    throw invalid("requires 2 to 1024 picture frames with declared sample sizes");
  }
  const times = only(tables, "stts")!;
  if (times.length < 8 || times.readUInt32BE(0) !== 0) throw invalid("invalid picture sample times");
  const entriesCount = times.readUInt32BE(4);
  if (!entriesCount || entriesCount > count || times.length !== 8 + entriesCount * 8) throw invalid("invalid picture frame delay table");
  let ticks = 0n;
  const ends: number[] = [];
  for (let i = 8; i < times.length; i += 8) {
    const repeat = times.readUInt32BE(i), delta = times.readUInt32BE(i + 4);
    if (!repeat || !delta || ends.length + repeat > count) throw invalid("invalid picture frame delay");
    for (let n = 0; n < repeat; n++) ends.push(microseconds(ticks += BigInt(delta), scale));
  }
  if (ends.length !== count) throw invalid("picture frame timing count does not match sample count");
  validateEdit(entries, movieScale, ends.at(-1)!);
  return { id, width, height, ends, ...(alphaOf === undefined ? {} : { alphaOf }) };
}

export function inspectAvif(bytes: Buffer, budget: number): AvifLayout {
  if (bytes.length > maxAvifInputBytes || !looksLikeAvif(bytes)) throw invalid("requires a bounded local animated AVIF");
  const top = boxes(bytes);
  const ftyp = only(top, "ftyp")!;
  const brands = Array.from({ length: ftyp.length / 4 }, (_, i) => ftyp.toString("latin1", i * 4, i * 4 + 4));
  brands.splice(1, 1); // skip minor version
  if (!brands.includes("avis") || top.some(x => x.type === "moof")) throw invalid("requires a non-fragmented AVIF animation");
  const movie = boxes(only(top, "moov")!);
  const movieScale = timescale(only(movie, "mvhd")!);
  const tracks = movie.filter(x => x.type === "trak");
  if (tracks.length < 1 || tracks.length > 2 || movie.some(x => x.type === "mvex")) {
    throw invalid("requires one picture track and at most one alpha track");
  }
  const roles = tracks.map(x => inspectTrack(x.body, movieScale));
  const color = roles.find(track => track.alphaOf === undefined);
  const alpha = roles.find(track => track.alphaOf !== undefined);
  if (!color || (roles.length === 2 && (!alpha || alpha.alphaOf !== color.id || alpha.width !== color.width ||
      alpha.height !== color.height || alpha.ends.length !== color.ends.length ||
      alpha.ends.some((end,i) => end !== color.ends[i])))) {
    throw invalid("color and alpha tracks must have matching source clocks and dimensions");
  }
  if (color.width * color.height * color.ends.length * 4 > budget) throw invalid("decoded-pixel budget exceeded");
  return { color, ...(alpha ? { alpha } : {}) };
}

type Stream = {
  index: number; id?: string; codec_name?: string; codec_tag_string?: string;
  width?: number; height?: number; pix_fmt?: string; color_range?: string;
  color_space?: string; color_transfer?: string; nb_frames?: string; time_base?: string;
};
type Packet = { stream_index: number; pts?: number; duration?: number };
type Probe = { streams?: Stream[]; packets?: Packet[] };

export function verifyAvifStreams(layout: AvifLayout, probe: Probe) {
  if (!Array.isArray(probe.streams) || probe.streams.length > 4 || !Array.isArray(probe.packets) ||
      probe.packets.length > 2 * maxAnimatedFrames + 2) throw invalid("unexpected FFprobe stream or packet count");
  const select = (track: Track, alpha: boolean) => {
    const matches = probe.streams!.filter(s => typeof s.id === "string" && /^0x[0-9a-f]+$/i.test(s.id) &&
      Number(s.id) === track.id && Number(s.nb_frames) === track.ends.length);
    const stream = matches[0];
    if (matches.length !== 1 || !stream || !Number.isSafeInteger(stream.index) || stream.index < 0 || stream.index > 3 ||
        stream.width !== track.width || stream.height !== track.height || stream.codec_name !== "av1" ||
        stream.codec_tag_string !== "av01" || stream.color_range !== "pc" ||
        (alpha ? stream.pix_fmt !== "gray" :
          stream.pix_fmt !== "yuv420p" || stream.color_space !== "smpte170m" || stream.color_transfer !== "iec61966-2-1")) {
      throw invalid("cannot identify the expected full-range 8-bit " + (alpha ? "alpha" : "picture") + " stream");
    }
    const base = /^1\/([1-9][0-9]{0,9})$/.exec(stream.time_base ?? "");
    const scale = base ? Number(base[1]) : 0;
    if (!scale || scale > 0xffffffff) throw invalid("unsupported packet clock");
    const packets = probe.packets!.filter(p => p.stream_index === stream.index);
    if (packets.length !== track.ends.length) throw invalid("decoded packet count does not match the AVIF sample table");
    let end = 0n;
    for (const [i,packet] of packets.entries()) {
      const { pts, duration } = packet;
      if (typeof pts !== "number" || !Number.isSafeInteger(pts) || BigInt(pts) !== end ||
          typeof duration !== "number" || !Number.isSafeInteger(duration) || duration < 1 ||
          microseconds(end += BigInt(duration), scale) !== track.ends[i]) {
        throw invalid("packet timeline does not match its AVIF sample table");
      }
    }
    return stream.index;
  };
  return { color: select(layout.color, false), alpha: layout.alpha ? select(layout.alpha, true) : undefined };
}

const movInput = ["-max_alloc", "134217728", "-protocol_whitelist", "file", "-f", "mov",
  "-enable_drefs", "0", "-use_absolute_path", "0", "-ignore_editlist", "1"];

function avifCommand(tool: "ffprobe" | "ffmpeg", args: string[], dir: string, error = invalid) {
  const binary = process.env[tool === "ffprobe" ? "RENDRIX_FFPROBE" : "RENDRIX_FFMPEG"] || tool;
  const exe = Bun.which(binary) ?? binary;
  let result;
  try {
    result = Bun.spawnSync([exe, ...args], { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      maxBuffer: 1_048_576, timeout: 20_000, killSignal: "SIGKILL" });
  } catch {
    throw error("could not start " + tool);
  }
  if (!result.success) {
    const detail = result.stderr.toString().trim().slice(0, 512);
    throw error(tool + " failed" + (detail ? ": " + detail : " (timeout or unsupported file)"));
  }
  return result.stdout.toString();
}

export function decodeAvif(bytes: Buffer, tempDir: string, budget: number) {
  const layout = inspectAvif(bytes, budget);
  const timeline: AnimatedTimeline = { width: layout.color.width, height: layout.color.height,
    ends: layout.color.ends, fileBytes: bytes.length };
  const dir = mkdtempSync(join(tempDir, "animated-avif-"));
  const source = join(dir, "source.avif");
  try {
    writeFileSync(source, bytes, { flag: "wx" });
    const proto = avifCommand("ffprobe", ["-v", "error", ...movInput, "-read_intervals", "%+#2051", "-show_entries",
      "stream=index,id,codec_name,codec_tag_string,width,height,pix_fmt,time_base,nb_frames,color_range,color_space,color_transfer:packet=stream_index,pts,duration",
      "-of", "json", "source.avif"], dir);
    const { color, alpha } = verifyAvifStreams(layout, JSON.parse(proto) as Probe);
    const conversion = "scale=iw:ih:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp:in_range=full:out_range=full,format=rgba";
    const output = alpha === undefined ? ["-map", "0:" + color, "-vf", conversion] :
      ["-filter_complex_threads", "1", "-filter_complex", `[0:${color}]${conversion}[color];[color][0:${alpha}]alphamerge[out]`, "-map", "[out]"];
    avifCommand("ffmpeg", ["-hide_banner", "-v", "error", "-xerror", "-nostdin", ...movInput, "-threads", "1", "-i", "source.avif",
      ...output, "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-threads", "1", "-pix_fmt", "rgba",
      "-frames:v", String(timeline.ends.length + 1), "-c:v", "png", "-f", "image2", "frame-%04d.png"], dir);
    unlinkSync(source);
    const names = readdirSync(dir).sort();
    if (names.length !== timeline.ends.length || names.some((name, i) => name !== "frame-" + String(i + 1).padStart(4, "0") + ".png")) {
      throw invalid("FFmpeg frame count did not match the validated timeline");
    }
    return { timeline, images: names.map(name => pathToFileURL(join(dir, name)).href) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

const invalidStill = (reason: string) => new Error("Img: AVIF " + reason);
const maxStillDimension = 8192;
const maxStillPixels = 16_777_216;
const sdrTransfers = new Set(["unknown", "bt709", "smpte170m", "smpte240m", "iec61966-2-1",
  "bt470m", "bt470bg", "bt2020-10", "bt2020-12", "gamma22", "gamma28"]);

/** Decode a single opaque, untransformed 8-bit SDR AVIF item for native Img. */
export function decodeStillAvif(bytes: Buffer, tempDir: string, remainingDecodedBytes: number) {
  let size;
  try {
    size = inspectImageDimensions(bytes, true);
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith(prefix)) {
      throw invalidStill(cause.message.slice(prefix.length));
    }
    throw cause;
  }
  const { width, height } = size;
  const pixels = width * height;
  const decodedBytes = pixels * 4;
  if (width > maxStillDimension || height > maxStillDimension || pixels > maxStillPixels ||
      decodedBytes > remainingDecodedBytes) throw invalidStill("exceeds the decoded-pixel budget");

  const folder = mkdtempSync(join(tempDir, "still-avif-"));
  const source = join(folder, "source.avif");
  const image = join(folder, "picture.png");
  try {
    writeFileSync(source, bytes, { flag: "wx" });
    const data = avifCommand("ffprobe", ["-v", "error", ...movInput, "-max_pixels", String(maxStillPixels), "-show_entries",
      "stream=index,codec_name,codec_type,width,height,pix_fmt,color_transfer", "-of", "json", "source.avif"],
      folder, invalidStill);
    const { streams } = JSON.parse(data) as { streams?: Array<{
      index: number; codec_name: string; codec_type: string; width: number; height: number;
      pix_fmt?: string; color_transfer?: string;
    }> };
    const stream = streams?.[0];
    if (streams?.length !== 1 || !stream || stream.index !== 0 || stream.codec_name !== "av1" ||
        stream.codec_type !== "video" || stream.width !== width || stream.height !== height ||
        stream.pix_fmt !== "yuv420p" || !sdrTransfers.has(stream.color_transfer ?? "unknown")) {
      throw invalidStill("requires a single opaque 8-bit SDR 4:2:0 image matching the declared dimensions");
    }
    avifCommand("ffmpeg", ["-hide_banner", "-v", "error", "-xerror", "-nostdin", ...movInput,
      "-threads", "1", "-max_pixels", String(maxStillPixels), "-i", "source.avif", "-map", "0:0", "-frames:v", "1",
      "-threads", "1", "-filter_threads", "1", "-pix_fmt", "rgba", "-c:v", "png", "-f", "image2",
      "-update", "1", "picture.png"], folder, invalidStill);

    // Confirm dimensions on the decoded intermediate, not just the container.
    const fd = openSync(image, "r");
    try {
      const header = Buffer.alloc(24);
      if (readSync(fd, header) !== header.length || header.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
          header.toString("ascii", 12, 16) !== "IHDR" ||
          header.readUInt32BE(16) !== width || header.readUInt32BE(20) !== height) {
        throw invalidStill("decoded dimensions do not match the primary item");
      }
    } finally {
      closeSync(fd);
    }
    unlinkSync(source);
    return { url: pathToFileURL(image).href, decodedBytes };
  } catch (cause) {
    rmSync(folder, { recursive: true, force: true });
    throw cause;
  }
}
