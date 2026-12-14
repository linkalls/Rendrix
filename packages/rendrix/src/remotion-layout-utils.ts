import { resolveEngineSync } from "./engine-path";

type TextMetrics = { width: number; height: number };
type FittedText = { fontSize: number; lines: string[] };

const keys = new Set(["text", "fontFamily", "fontSize", "fontWeight", "letterSpacing",
  "textTransform", "validateFontIsLoaded", "additionalStyles", "fontVariantNumeric"]);
const px = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)px$/i;
const unitless = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const transforms = new Set(["none", "uppercase", "lowercase", "capitalize"]);
const numericSpacing = new Set(["normal", "tabular-nums", "proportional-nums"]);

const avoidJapaneseLineStart = new Set("、。，．・：；？！ー〜～…‥々ゝゞヽヾぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ」』】）］｝〉》〕〗〙〛’”)]},.!?;:");
const avoidJapaneseLineEnd = new Set("「『【（［｛〈《〔〖〘〚‘“([{");
const japaneseGlue = new Set("・〜～");
const japaneseLetters = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
let japaneseSegmenter: Intl.Segmenter | undefined;
let graphemeSegmenter: Intl.Segmenter | undefined;

function* japaneseSegments(paragraph: string, character: boolean) {
  const words = japaneseSegmenter ??= new Intl.Segmenter("ja", { granularity: "word" });
  for (const { segment } of words.segment(paragraph)) {
    if (!character || !japaneseLetters.test(segment)) {
      yield segment;
      continue;
    }
    const graphemes = graphemeSegmenter ??= new Intl.Segmenter("ja", { granularity: "grapheme" });
    let other = "";
    for (const { segment: glyph } of graphemes.segment(segment)) {
      if (japaneseLetters.test(glyph) || avoidJapaneseLineStart.has(glyph) || avoidJapaneseLineEnd.has(glyph)) {
        if (other) yield other;
        other = "";
        yield glyph;
      } else {
        other += glyph;
      }
    }
    if (other) yield other;
  }
}

/** Word or Japanese grapheme boundaries with a small punctuation rule set, not full JIS typesetting. */
export function japaneseFitParts(text: string, character = false): string[][] {
  return text.split(/\r\n|[\r\n]/u).map((paragraph) => {
    const parts: string[] = [];
    let spaces = "", last = "";
    for (const segment of japaneseSegments(paragraph, character)) {
      if (!segment.trim()) {
        spaces += segment;
        continue;
      }
      const glyphs = Array.from(segment);
      if (parts.length && (avoidJapaneseLineStart.has(glyphs[0]) ||
          avoidJapaneseLineEnd.has(last) || japaneseGlue.has(last))) {
        parts[parts.length - 1] += spaces + segment;
      } else {
        parts.push(spaces + segment);
      }
      spaces = "";
      last = glyphs[glyphs.length - 1];
    }
    if (parts.length) parts[parts.length - 1] += spaces;
    else parts.push(spaces);
    return parts;
  });
}

function pixels(label: string, value: unknown, lo: number, hi: number, method: string) {
  const result = typeof value === "number" ? value : typeof value === "string" && px.test(value.trim())
    ? Number(value.trim().slice(0, -2)) : NaN;
  if (!Number.isFinite(result) || result < lo || result > hi) {
    throw new Error(`${method}: ${label} must be between ${lo} and ${hi} CSS pixels`);
  }
  return result;
}

// Accept literal family names and quoted names, not CSS escape syntax or
// undeclared system families. Only resolved paths reach the native worker.
function localFontFamilyList(value: unknown, method: string): string[] {
  if (typeof value !== "string" || !value.trim() || value.length > 528 || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new Error(`${method}: fontFamily must name up to four local fonts`);
  }
  const text = value.trim();
  const parts = / *(?:"([^"]+)"|'([^']+)'|([^"',]+?)) *(,|$)/gyu;
  const families: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    parts.lastIndex = offset;
    const found = parts.exec(text);
    const name = (found?.[1] ?? found?.[2] ?? found?.[3] ?? "").trim();
    if (!found || !name || name.length > 128 || families.length === 4 ||
        (found[4] === "," && parts.lastIndex === text.length)) {
      throw new Error(`${method}: fontFamily must name up to four comma-separated local fonts`);
    }
    families.push(name);
    offset = parts.lastIndex;
  }
  if (new Set(families.map(name => name.toLowerCase())).size !== families.length) {
    throw new Error(`${method}: fontFamily must not repeat a font`);
  }
  return families;
}

export function createLocalTextMeasurer(findFont: (family: string, weight: number) => string | undefined,
  enginePath?: string,
) {
  const cache = new Map<string, TextMetrics>();
  const fitCache = new Map<string, FittedText>();

  function parseStyle(input: unknown, method: string, minSize: number, maxSize: number, widthOnly = false) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError(`${method} expects an options object`);
    }
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined && !keys.has(key)) throw new Error(`${method}: unsupported option ` + key);
    }
    const { text, fontFamily, fontSize, fontWeight = "normal", letterSpacing = "normal",
      textTransform = "none", validateFontIsLoaded, additionalStyles, fontVariantNumeric = "normal" } = input as Record<string, unknown>;
    if (typeof text !== "string" || text.length > 8192 || Array.from(text).length > 4096 ||
        /[\t\0]/.test(text) || (text.match(/\r|\n/g)?.length ?? 0) > 128) {
      throw new Error(`${method}: text must contain at most 4096 characters and 128 line breaks, with no tabs or NUL`);
    }
    const families = localFontFamilyList(fontFamily, method);
    if (validateFontIsLoaded !== undefined && typeof validateFontIsLoaded !== "boolean") {
      throw new Error(`${method}: validateFontIsLoaded must be a boolean`);
    }
    const weightText = fontWeight === "normal" ? "400" : fontWeight === "bold" ? "700"
      : typeof fontWeight === "string" || typeof fontWeight === "number" ? String(fontWeight) : "";
    if (!/^(?:[1-9][0-9]{0,2}|1000)$/.test(weightText)) {
      throw new Error(`${method}: fontWeight must be normal, bold or an integer from 1 to 1000`);
    }
    const weight = Number(weightText);
    const fonts = families.map(family => {
      const font = findFont(family, weight);
      if (!font && (family.toLowerCase() !== "roboto" || weight !== 400)) {
        throw new Error(`${method}: use bundled Roboto (400) or register each matching normal-style local font with loadFont`);
      }
      return font ?? null;
    });
    // Retain the original worker request for single-font callers.
    const fontInput = fonts.length === 1 ? { font: fonts[0] ?? undefined } : { fontStack: fonts };
    if (typeof textTransform !== "string" || !transforms.has(textTransform)) {
      throw new Error(`${method}: unsupported textTransform`);
    }
    const numeric = typeof fontVariantNumeric === "string" ? fontVariantNumeric.trim().toLowerCase() : "";
    if (!numericSpacing.has(numeric)) {
      throw new Error(`${method}: fontVariantNumeric must be normal, tabular-nums or proportional-nums`);
    }
    const size = pixels("fontSize", fontSize, minSize, maxSize, method);
    let lineHeight: number | undefined;
    if (additionalStyles !== undefined) {
      if (!additionalStyles || typeof additionalStyles !== "object" || Array.isArray(additionalStyles)) {
        throw new Error(`${method}: additionalStyles must be an object`);
      }
      for (const [key, value] of Object.entries(additionalStyles)) {
        if (value === undefined) continue;
        if (key !== "lineHeight") throw new Error(`${method}: unsupported additional style ` + key);
        if (value === "normal") continue;
        if (typeof value === "string" && px.test(value.trim())) {
          lineHeight = pixels("lineHeight", value, 0, 2048, method);
          continue;
        }
        const factor = typeof value === "number" ? value
          : typeof value === "string" && unitless.test(value.trim()) ? Number(value.trim()) : NaN;
        if (!Number.isFinite(factor) || factor < 0 || factor > 2048) {
          throw new Error(`${method}: lineHeight must be normal, a CSS pixel string, or a finite unitless multiplier from 0 to 2048`);
        }
        // Multiplied line-height affects height, not glyph advances. The
        // multiline fit varies candidate font sizes and uses only glyph
        // advances, so it does not need a resolved height at its size cap.
        if (!widthOnly) lineHeight = pixels("lineHeight", size * factor, 0, 2048, method);
      }
    }
    return { text, ...fontInput, fontSize: size,
      letterSpacing: letterSpacing === "normal" ? 0 : pixels("letterSpacing", letterSpacing, -64, 64, method),
      lineHeight, textTransform, fontVariantNumeric: numeric === "normal" ? undefined : numeric };
  }

  function measureText(input: unknown): TextMetrics {
    const style = parseStyle(input, "measureText", 1, 512);
    const request = JSON.stringify(style);
    if (!style.text) return { width: 0, height: 0 };
    const existing = cache.get(request);
    if (existing) return { ...existing };
    const result = Bun.spawnSync([resolveEngineSync(enginePath), "measure-text"], {
      stdin: Buffer.from(request), stdout: "pipe", stderr: "pipe",
      timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 4096,
    });
    if (!result.success) {
      const detail = result.stderr.toString().trim().slice(0, 512);
      throw new Error("measureText: native worker failed" + (detail ? ": " + detail : " (worker unavailable or timed out)"));
    }
    const output = JSON.parse(result.stdout.toString()) as Partial<TextMetrics>;
    if (typeof output.width !== "number" || !Number.isFinite(output.width) || output.width < 0 ||
        typeof output.height !== "number" || !Number.isFinite(output.height) || output.height < 0) {
      throw new Error("measureText: native worker returned invalid dimensions");
    }
    const metrics = { width: output.width, height: output.height };
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(request, metrics);
    return { ...metrics };
  }
  function fitText(input: unknown): { fontSize: number } {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("fitText expects an options object");
    }
    const { withinWidth, fontSize: unsupportedSize, ...metricsOptions } = input as Record<string, unknown>;
    if (unsupportedSize !== undefined) throw new Error("fitText: use withinWidth, not fontSize");
    if (typeof withinWidth !== "number" || !Number.isFinite(withinWidth) || withinWidth < 0) {
      throw new Error("fitText: withinWidth must be a finite nonnegative number in CSS pixels");
    }
    // Match the observed scaling behavior of Remotion 4.0.547, not an
    // iterative fit. Fixed pixel tracking is measured at the reference
    // size, so a result is not an exact line fit with nonzero tracking.
    const referenceSize = 100;
    const { width } = measureText({ ...metricsOptions, fontSize: referenceSize });
    return { fontSize: withinWidth / (width / referenceSize) };
  }
  function fillTextBox(input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("fillTextBox expects an options object");
    }
    const { maxBoxWidth, maxLines } = input as Record<string, unknown>;
    if (typeof maxBoxWidth !== "number" || !Number.isFinite(maxBoxWidth) || maxBoxWidth < 0) {
      throw new Error("fillTextBox: maxBoxWidth must be a finite nonnegative number in CSS pixels");
    }
    if (typeof maxLines !== "number" || !Number.isSafeInteger(maxLines) || maxLines < 1) {
      throw new Error("fillTextBox: maxLines must be a positive integer");
    }
    let lineWidth = 0;
    let lines = 1;
    return {
      add(options: unknown): { exceedsBox: boolean; newLine: boolean } {
        const { width } = measureText(options);
        const nextWidth = lineWidth + width;
        // The raw span decides whether it fits on this line. When a span
        // becomes the first ink on a line, indentation doesn't accumulate.
        const startWidth = () => {
          const args = options as Record<string, unknown> & { text: string };
          const text = args.text.trimStart();
          return text === args.text ? width : measureText({ ...args, text }).width;
        };
        if (Math.ceil(nextWidth) <= maxBoxWidth) {
          lineWidth = lineWidth === 0 ? startWidth() : nextWidth;
          return { exceedsBox: false, newLine: false };
        }
        if (lines >= maxLines) return { exceedsBox: true, newLine: false };
        const wrappedWidth = startWidth();
        if (Math.ceil(wrappedWidth) > maxBoxWidth) {
          return { exceedsBox: true, newLine: false };
        }
        // Keep fractional widths; only round the comparisons. Overflow
        // leaves the current width and line count unchanged.
        lines++;
        lineWidth = wrappedWidth;
        return { exceedsBox: false, newLine: true };
      },
    };
  }
  function fitTextOnNLines(input: unknown): FittedText {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("fitTextOnNLines expects an options object");
    }
    const { maxBoxWidth, maxLines, maxFontSize = 2000, fontSize, wrap, ...options } = input as Record<string, unknown>;
    if (wrap !== undefined && wrap !== "japanese" && wrap !== "japanese-character") {
      throw new Error('fitTextOnNLines: wrap must be "japanese" or "japanese-character" when specified');
    }
    if (fontSize !== undefined) throw new Error("fitTextOnNLines: use maxFontSize, not fontSize");
    if (typeof maxBoxWidth !== "number" || !Number.isFinite(maxBoxWidth) || maxBoxWidth < 0) {
      throw new Error("fitTextOnNLines: maxBoxWidth must be a finite nonnegative number in CSS pixels");
    }
    if (typeof maxLines !== "number" || !Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > 4096) {
      throw new Error("fitTextOnNLines: maxLines must be an integer from 1 to 4096");
    }
    if (typeof maxFontSize !== "number" || !Number.isFinite(maxFontSize) || maxFontSize < 0.1 || maxFontSize > 2000) {
      throw new Error("fitTextOnNLines: maxFontSize must be a number from 0.1 to 2000");
    }
    const { fontSize: cap, ...style } = parseStyle({ ...options, fontSize: maxFontSize }, "fitTextOnNLines", 0.1, 2000, true);
    const fitOptions = { ...style, maxFontSize: cap, maxBoxWidth, maxLines };
    // These normalized inputs determine the wrap parts. Check the result
    // before segmenting repeated captions or building a worker request.
    const normalized = JSON.stringify(fitOptions);
    const key = wrap === undefined ? normalized : wrap + ":" + normalized;
    const cached = fitCache.get(key);
    if (cached) return { fontSize: cached.fontSize, lines: [...cached.lines] };
    const japaneseParts = wrap === undefined ? undefined : japaneseFitParts(style.text, wrap === "japanese-character");
    if (japaneseParts) {
      if (japaneseParts.reduce((count, paragraph) => count + paragraph.length, 0) > 96) {
        throw new Error("fitTextOnNLines: Japanese wrap exceeds 96 parts");
      }
    } else if (style.text.split(" ").length > 96) {
      throw new Error("fitTextOnNLines: text exceeds 96 space-separated parts");
    }
    const request = japaneseParts === undefined ? normalized : JSON.stringify({ ...fitOptions, japaneseParts });
    if (Buffer.byteLength(request) > 32 * 1024) throw new Error("fitTextOnNLines: request exceeds 32 KiB");
    const result = Bun.spawnSync([resolveEngineSync(enginePath), "fit-text-on-n-lines"], {
      stdin: Buffer.from(request), stdout: "pipe", stderr: "pipe",
      timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024,
    });
    if (!result.success) {
      const detail = result.stderr.toString().trim().slice(0, 512);
      throw new Error("fitTextOnNLines: native worker failed" + (detail ? ": " + detail : " (worker unavailable or timed out)"));
    }
    const output = JSON.parse(result.stdout.toString()) as Partial<FittedText> | null;
    if (!output || typeof output.fontSize !== "number" || !Number.isFinite(output.fontSize) ||
        output.fontSize < 0.1 || output.fontSize > cap || !Array.isArray(output.lines) ||
        output.lines.length > maxLines || !output.lines.every((line) => typeof line === "string")) {
      throw new Error("fitTextOnNLines: native worker returned invalid text fit");
    }
    const fit = { fontSize: output.fontSize, lines: output.lines };
    if (fitCache.size >= 256) fitCache.delete(fitCache.keys().next().value!);
    fitCache.set(key, fit);
    return { fontSize: fit.fontSize, lines: [...fit.lines] };
  }
  return { measureText, fitText, fillTextBox, fitTextOnNLines };
}
