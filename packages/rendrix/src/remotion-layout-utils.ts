import { resolveEngineSync } from "./engine-path";

type TextMetrics = { width: number; height: number };

const keys = new Set(["text", "fontFamily", "fontSize", "fontWeight", "letterSpacing",
  "textTransform", "validateFontIsLoaded", "additionalStyles"]);
const px = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)px$/i;
const transforms = new Set(["none", "uppercase", "lowercase", "capitalize"]);

function pixels(label: string, value: unknown, lo: number, hi: number) {
  const result = typeof value === "number" ? value : typeof value === "string" && px.test(value.trim())
    ? Number(value.trim().slice(0, -2)) : NaN;
  if (!Number.isFinite(result) || result < lo || result > hi) {
    throw new Error(`measureText: ${label} must be between ${lo} and ${hi} CSS pixels`);
  }
  return result;
}

export function createLocalTextMeasurer(findFont: (family: string, weight: number) => string | undefined,
  enginePath?: string,
) {
  const cache = new Map<string, TextMetrics>();
  function measureText(input: unknown): TextMetrics {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("measureText expects an options object");
    }
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined && !keys.has(key)) throw new Error("measureText: unsupported option " + key);
    }
    const { text, fontFamily, fontSize, fontWeight = "normal", letterSpacing = "normal",
      textTransform = "none", validateFontIsLoaded, additionalStyles } = input as Record<string, unknown>;
    if (typeof text !== "string" || text.length > 8192 || Array.from(text).length > 4096 ||
        /[\t\0]/.test(text) || (text.match(/\r|\n/g)?.length ?? 0) > 128) {
      throw new Error("measureText: text must contain at most 4096 characters and 128 line breaks, with no tabs or NUL");
    }
    if (typeof fontFamily !== "string" || !fontFamily.trim() || fontFamily.length > 130) {
      throw new Error("measureText: fontFamily must name a single local font");
    }
    if (validateFontIsLoaded !== undefined && typeof validateFontIsLoaded !== "boolean") {
      throw new Error("measureText: validateFontIsLoaded must be a boolean");
    }
    const family = fontFamily.trim().replace(/^(['"])(.*)\1$/, "$2");
    const weightText = fontWeight === "normal" ? "400" : fontWeight === "bold" ? "700"
      : typeof fontWeight === "string" || typeof fontWeight === "number" ? String(fontWeight) : "";
    if (!/^(?:[1-9][0-9]{0,2}|1000)$/.test(weightText)) {
      throw new Error("measureText: fontWeight must be normal, bold or an integer from 1 to 1000");
    }
    const weight = Number(weightText);
    const font = findFont(family, weight);
    if (!font && (family.toLowerCase() !== "roboto" || weight !== 400)) {
      throw new Error("measureText: use bundled Roboto (400) or register the matching normal-style local TTF/OTF face with loadFont");
    }
    if (typeof textTransform !== "string" || !transforms.has(textTransform)) {
      throw new Error("measureText: unsupported textTransform");
    }
    let lineHeight: number | undefined;
    if (additionalStyles !== undefined) {
      if (!additionalStyles || typeof additionalStyles !== "object" || Array.isArray(additionalStyles)) {
        throw new Error("measureText: additionalStyles must be an object");
      }
      for (const [key, value] of Object.entries(additionalStyles)) {
        if (value === undefined) continue;
        if (key !== "lineHeight") throw new Error("measureText: unsupported additional style " + key);
        if (value !== "normal") {
          if (typeof value !== "string" || !px.test(value.trim())) {
            throw new Error("measureText: lineHeight must be normal or a CSS pixel string");
          }
          lineHeight = pixels("lineHeight", value, 0, 2048);
        }
      }
    }
    const request = JSON.stringify({ text, font, fontSize: pixels("fontSize", fontSize, 1, 512),
      letterSpacing: letterSpacing === "normal" ? 0 : pixels("letterSpacing", letterSpacing, -64, 64),
      lineHeight, textTransform });
    if (!text) return { width: 0, height: 0 };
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
  return { measureText, fitText, fillTextBox };
}
