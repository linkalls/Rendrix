import type { Subtitle } from "./timeline";

const references = { amp: "&", lt: "<", gt: ">", lrm: "\u200e", rlm: "\u200f", nbsp: "\u00a0" } as const;

/** Read common WebVTT references once. Cue tags remain literal text. */
export function decodePlainWebVttText(text: string): string {
  return text.replace(/&(amp|lt|gt|lrm|rlm|nbsp);/gu, (_, ref: keyof typeof references) => references[ref]);
}

function clock(ms: number) {
  const two = (n: number) => String(n).padStart(2, "0");
  return two(Math.floor(ms / 3_600_000)) + ":" + two(Math.floor(ms / 60_000) % 60) + ":" +
    two(Math.floor(ms / 1_000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}

/** Serialize sorted, already retimed text cues; never emit cue markup. */
export function writePlainWebVtt(cues: readonly Subtitle[]): string {
  const lines = ["WEBVTT", ""];
  for (const cue of cues) {
    const text = cue.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    lines.push(clock(cue.startMs) + " --> " + clock(cue.endMs), text, "");
  }
  return lines.join("\n") + "\n";
}
