import { parseSrt as readSrt, parseWebVtt, type Subtitle } from "./timeline";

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

export function parseSrt({ input }: { input: string }) {
  return toCaptions(readSrt(input));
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
  let previous: Caption | undefined;
  let page: TikTokPage | undefined;
  for (const caption of captions) {
    validateCue(caption);
    if (previous && caption.startMs < previous.startMs) throw new Error("Caption starts must be chronological");
    const wordBoundary = /^\s/.test(caption.text);
    const startsPage = !page || previous?.pageBreakAfter || (wordBoundary && (
      page.durationMs > combineTokensWithinMilliseconds ||
      caption.startMs - (previous?.endMs ?? 0) >= breakOnSilenceAfterMilliseconds));
    if (startsPage) {
      if (page) page.durationMs = caption.startMs - page.startMs;
      page = { text: "", startMs: caption.startMs, durationMs: 0, tokens: [] };
      pages.push(page);
    }
    const current = page!;
    const text = startsPage ? caption.text.trimStart() : caption.text;
    current.text += text;
    current.durationMs = Math.max(current.durationMs, caption.endMs - current.startMs);
    current.tokens.push({ text, fromMs: caption.startMs, toMs: caption.endMs,
      ...(caption.pageBreakAfter ? { pageBreakAfter: true } : {}) });
    previous = caption;
  }
  return { pages };
}
