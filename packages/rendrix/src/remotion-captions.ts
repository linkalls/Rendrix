import { parseWebVtt, type Subtitle } from "./timeline";

export type Caption = Subtitle & {
  timestampMs: number | null;
  confidence: number | null;
  pageBreakAfter?: boolean;
};

function toCaptions(cues: Subtitle[]): { captions: Caption[] } {
  return { captions: cues.map(cue => ({
    ...cue, confidence: 1, timestampMs: cue.startMs + (cue.endMs - cue.startMs) / 2,
  })) };
}

function parseStrictSrt(input: string): Subtitle[] {
  const numberedLines = input.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const cues: Subtitle[] = [];
  let first = 0;
  while (first < numberedLines.length) {
    if (!numberedLines[first].trim()) {
      first++;
      continue;
    }
    const index = cues.length + 1;
    const fail = (line: number, reason: string): never => {
      throw new Error("SRT cue " + index + ", line " + (line + 1) + ": " + reason);
    };
    if (!/^\d+$/.test(numberedLines[first].trim())) fail(first, "expected a numeric cue index");
    const timingIndex = first + 1;
    const words = (numberedLines[timingIndex] ?? "").trim().split(/\s+/);
    if (words.length < 3 || words[1] !== "-->") fail(timingIndex, "expected start --> end timestamps");
    const readTime = (token: string) => {
      const fields = /^(\d+):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(token);
      if (!fields) return fail(timingIndex, "invalid timestamp " + JSON.stringify(token));
      const [, hours, minutes, seconds, milliseconds] = fields;
      const value = Number(hours) * 3_600_000 + Number(minutes) * 60_000 + Number(seconds) * 1000 + Number(milliseconds);
      if (!Number.isSafeInteger(value)) fail(timingIndex, "timestamp exceeds the safe integer range");
      return value;
    };
    const startMs = readTime(words[0]);
    const endMs = readTime(words[2]);
    if (endMs < startMs) fail(timingIndex, "end must not be earlier than start");
    for (const setting of words.slice(3)) {
      if (!/^(?:[XY][12]:\d+|(?:align|position|line|size|vertical):\S+)$/.test(setting)) {
        fail(timingIndex, "unexpected cue setting " + JSON.stringify(setting));
      }
    }
    const textIndex = timingIndex + 1;
    let after = textIndex;
    while (after < numberedLines.length && numberedLines[after].trim()) after++;
    if (after === textIndex) fail(textIndex, "expected cue text");
    cues.push({ startMs, endMs, text: numberedLines.slice(textIndex, after).join("\n").trimEnd() });
    first = after;
  }
  if (!cues.length) throw new Error("SRT: no timed captions found");
  return cues;
}

// Keep the scoped import tolerant without weakening Rendrix's native SRT parser.
function parseLooseSrt(input: string): Subtitle[] {
  const lines = input.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const cues: Subtitle[] = [];
  const timingLine = /^\s*(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/;
  const indexLine = /^\s*\d+\s*$/;
  const readTime = (token: string) => {
    const fields = /^(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/.exec(token);
    if (!fields) return undefined;
    const [, hours, minutes, seconds, milliseconds] = fields;
    const ms = ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(milliseconds);
    return Number.isSafeInteger(ms) ? ms : undefined;
  };
  for (let i = 0; i < lines.length;) {
    if (indexLine.test(lines[i])) i++;
    const timing = timingLine.exec(lines[i++] ?? "");
    if (!timing) continue;
    const first = i;
    while (i < lines.length && lines[i].trim()) {
      if (indexLine.test(lines[i]) && timingLine.test(lines[i + 1] ?? "")) break;
      i++;
    }
    const startMs = readTime(timing[1]);
    const endMs = readTime(timing[2]);
    if (startMs === undefined || endMs === undefined || endMs <= startMs) continue;
    cues.push({ startMs, endMs, text: lines.slice(first, i).join("\n").trimEnd() });
  }
  return cues;
}

export function parseSrt({ input, strict = false }: { input: string; strict?: boolean }) {
  return toCaptions(strict ? parseStrictSrt(input) : parseLooseSrt(input));
}

export function parseVtt({ input }: { input: string }) {
  return toCaptions(parseWebVtt(input));
}

function validateCue({ startMs, endMs, text }: Subtitle) {
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
      startMs < 0 || endMs <= startMs || typeof text !== "string") {
    throw new Error("Invalid caption times or text");
  }
}

function srtTime(ms: number): string {
  const parts = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  return parts.map(part => String(part).padStart(2, "0")).join(":") + "," + String(ms % 1000).padStart(3, "0");
}

export function serializeSrt({ lines }: { lines: readonly (readonly Caption[])[] }): string {
  const cues: Subtitle[] = [];
  for (const line of lines) {
    let startMs: number | undefined;
    let endMs = 0;
    let text = "";
    for (const caption of line) {
      validateCue(caption);
      startMs ??= caption.startMs;
      endMs = caption.endMs;
      text += caption.text;
      if (caption.pageBreakAfter) {
        cues.push({ startMs, endMs, text });
        startMs = undefined;
        text = "";
      }
    }
    if (startMs !== undefined) cues.push({ startMs, endMs, text });
  }
  return cues.map((cue, index) => {
    validateCue(cue);
    return `${index + 1}\n${srtTime(cue.startMs)} --> ${srtTime(cue.endMs)}\n${cue.text}\n`;
  }).join("\n");
}

type Token = { text: string; fromMs: number; toMs: number; pageBreakAfter?: boolean };
export type TikTokPage = { text: string; startMs: number; durationMs: number; tokens: Token[] };

export function createTikTokStyleCaptions({
  captions, combineTokensWithinMilliseconds, breakOnSilenceAfterMilliseconds = Infinity,
}: {
  captions: readonly Caption[];
  combineTokensWithinMilliseconds: number;
  breakOnSilenceAfterMilliseconds?: number;
}): { pages: TikTokPage[] } {
  if (!Number.isFinite(combineTokensWithinMilliseconds) || combineTokensWithinMilliseconds < 0 ||
      !(breakOnSilenceAfterMilliseconds >= 0)) throw new Error("Invalid caption page interval");
  const pages: TikTokPage[] = [];
  let previousStartMs = -1;
  let explicitBreak = false;
  let page: TikTokPage | undefined;
  for (const caption of captions) {
    validateCue(caption);
    if (caption.startMs < previousStartMs) throw new Error("Caption starts must be chronological");
    previousStartMs = caption.startMs;
    const visibleText = caption.text.trim() !== "";
    const wordBoundary = /^\s/.test(caption.text);
    // Use the active page's latest end, not just the previous token's:
    // chronological token starts can still have overlapping durations.
    const silenceBreak = page !== undefined && breakOnSilenceAfterMilliseconds !== Infinity &&
      caption.startMs - (page.startMs + page.durationMs) >= breakOnSilenceAfterMilliseconds;
    const startsPage = !page || explicitBreak || silenceBreak ||
      (wordBoundary && page.durationMs > combineTokensWithinMilliseconds);
    // Empty recognizer tokens can carry separators, but must not create blank pages.
    if (startsPage && !visibleText) {
      explicitBreak ||= caption.pageBreakAfter === true;
      continue;
    }
    if (startsPage) {
      // Leave a real pause empty rather than extending old captions into it.
      if (page && !silenceBreak) page.durationMs = caption.startMs - page.startMs;
      page = { text: "", startMs: caption.startMs, durationMs: 0, tokens: [] };
      pages.push(page);
    }
    const current = page!;
    const text = startsPage ? caption.text.trimStart() : caption.text;
    current.text += text;
    current.durationMs = Math.max(current.durationMs, caption.endMs - current.startMs);
    if (visibleText) current.tokens.push({ text, fromMs: caption.startMs, toMs: caption.endMs,
      ...(caption.pageBreakAfter ? { pageBreakAfter: true } : {}) });
    explicitBreak = caption.pageBreakAfter === true;
  }
  return { pages };
}
