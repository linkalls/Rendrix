import { closeSync, fstatSync, openSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { localProbePathSync } from "./remotion-local-asset";
import { unpackWoff1, woff1Signature, woff2Signature } from "./woff";

const maxFileBytes = 32 * 1024 * 1024;
const maxFaces = 32;
const supportedOptions = new Set(["family", "url", "format", "weight", "style"]);

// These strings end up in a raw-text HTML style element. Escape CSS syntax
// and HTML's opening angle bracket independently of URL percent encoding.
function cssString(value: string) {
  return '"' + value.replace(/["\\<>\x00-\x1f\x7f]/g, char => "\\" + char.charCodeAt(0).toString(16) + " ") + '"';
}

function checkedSfntFormat(header: Buffer, size: number, readDirectory: (length: number) => Buffer): "truetype" | "opentype" {
  const signature = header.readUInt32BE();
  if (signature !== 0x00010000 && signature !== 0x4f54544f) {
    throw new Error("loadFont: expected a local TrueType, OpenType or WOFF font");
  }
  const invalid = () => new Error("loadFont: invalid font table directory");
  const count = header.readUInt16BE(4);
  if (count < 1 || count > 256 || 12 + count * 16 > size) throw invalid();
  const tables = readDirectory(count * 16);
  if (tables.length !== count * 16) throw invalid();
  const tags = new Set<string>();
  for (let i = 0; i < tables.length; i += 16) {
    const tag = tables.toString("latin1", i, i + 4);
    const start = tables.readUInt32BE(i + 8);
    const bytes = tables.readUInt32BE(i + 12);
    if (tags.has(tag) || start < 12 + tables.length || start + bytes > size) throw invalid();
    tags.add(tag);
  }
  const outline = signature === 0x00010000 ? tags.has("glyf") && tags.has("loca")
    : tags.has("CFF ") || tags.has("CFF2");
  if (!outline || !["cmap", "head", "hhea", "hmtx", "maxp", "name"].every(tag => tags.has(tag))) throw invalid();
  return signature === 0x00010000 ? "truetype" : "opentype";
}

function checkedFont(file: string) {
  const fd = openSync(file, "r");
  try {
    const { size } = fstatSync(fd);
    if (size > maxFileBytes) throw new Error("loadFont: font exceeds 32 MiB");
    const read = (length: number, pos: number) => {
      const data = Buffer.alloc(length);
      return data.subarray(0, readSync(fd, data, 0, length, pos));
    };
    const header = read(12, 0);
    if (header.length < 12) throw new Error("loadFont: truncated font header");
    const signature = header.readUInt32BE();
    if (signature === woff2Signature) throw new Error("loadFont: WOFF2 is unsupported; use WOFF, TTF or OTF");
    if (signature === woff1Signature) {
      const unpacked = unpackWoff1(read(size, 0), maxFileBytes);
      const format = checkedSfntFormat(unpacked, unpacked.length, length => unpacked.subarray(12, 12 + length));
      return { format, unpacked };
    }
    return { format: checkedSfntFormat(header, size, length => read(length, 12)), unpacked: null };
  } finally { closeSync(fd); }
}

export function createLocalFontRegistry(directory: string, resolveSource: (src: string) => string, unpackDirectory?: string) {
  const rules = new Map<string, { css: string; file: string; source: string; family: string }>();
  const unpackedFiles = new Map<string, { file: string; format: "truetype" | "opentype" }>();
  let sealed = false;
  function loadFont(input: unknown): Promise<void> {
    if (sealed) throw new Error("loadFont must run while importing the Remotion entry, before registerRoot's component renders");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("loadFont expects an options object");
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined && !supportedOptions.has(key)) throw new Error("loadFont: unsupported option " + key);
    }
    const { family, url, format, style = "normal", weight = "normal" } = input as Record<string, unknown>;
    if (typeof family !== "string" || !family.trim() || family.length > 128 || /[\x00-\x1f\x7f]/.test(family)) {
      throw new Error("loadFont: family must be a nonempty name of at most 128 characters");
    }
    if (typeof url !== "string" || !url.trim()) throw new Error("loadFont: url must name a local font file");
    if (format !== undefined && format !== "truetype" && format !== "opentype" && format !== "woff") {
      throw new Error("loadFont: native font registration supports only truetype, opentype and woff (not WOFF2)");
    }
    if (style !== "normal" && style !== "italic") throw new Error("loadFont: use normal or italic style");
    const normalizedWeight = weight === "normal" ? "400" : weight === "bold" ? "700" : String(weight);
    if ((typeof weight !== "string" && typeof weight !== "number") ||
        !/^(?:[1-9][0-9]{0,2}|1000)$/.test(normalizedWeight)) {
      throw new Error("loadFont: weight must be normal, bold or an integer from 1 to 1000");
    }
    const source = localProbePathSync(resolveSource(url), directory, "loadFont", "font");
    const key = JSON.stringify([family.toLowerCase(), style, normalizedWeight]);
    const prior = rules.get(key);
    if (!prior && rules.size >= maxFaces) throw new Error("loadFont: maximum of 32 faces per scoped entry");
    const cached = unpackedFiles.get(source);
    const checked = cached ? { format: cached.format, unpacked: null } : checkedFont(source);
    const actualFormat = cached || checked.unpacked ? "woff" : checked.format;
    if (format !== undefined && format !== actualFormat) throw new Error("loadFont: format does not match the font signature");
    if (prior?.source === source && prior.family === family) return Promise.resolve();
    if (prior) throw new Error("loadFont: a different face already uses that family, style and weight");
    let file = cached?.file ?? source;
    if (checked.unpacked) {
      if (!unpackDirectory) throw new Error("loadFont: a temporary entry directory is required for WOFF");
      const suffix = checked.format === "truetype" ? "ttf" : "otf";
      file = join(unpackDirectory, `rendrix-unpacked-font-${unpackedFiles.size}.${suffix}`);
      writeFileSync(file, checked.unpacked, { flag: "wx" });
      unpackedFiles.set(source, { file, format: checked.format });
    }
    const css = `@font-face{font-family:${cssString(family)};src:url(${cssString(pathToFileURL(file).href)}) format("${checked.format}");font-style:${style};font-weight:${normalizedWeight};}`;
    rules.set(key, { css, file, source, family });
    return Promise.resolve();
  }
  function seal() {
    sealed = true;
    return [...rules.values()].map(rule => rule.css).join("\n");
  }
  function measureFace(family: string, weight: number) {
    return rules.get(JSON.stringify([family.toLowerCase(), "normal", String(weight)]))?.file;
  }
  return { loadFont, seal, measureFace };
}
