import { describe, expect, test } from "bun:test";
import { createTikTokStyleCaptions, type Caption } from "../packages/rendrix/src/remotion-captions";

function word(text: string, startMs: number, endMs: number, pageBreakAfter = false): Caption {
  return { text, startMs, endMs, pageBreakAfter, confidence: 1, timestampMs: (startMs + endMs) / 2 };
}

describe("caption pagination with empty recognizer tokens", () => {
  const pages = (captions: Caption[], combineTokensWithinMilliseconds = 5000) =>
    createTikTokStyleCaptions({ captions, combineTokensWithinMilliseconds }).pages;

  test("drops blank-only input and starts at the actual first words", () => {
    expect(pages([word("  ", 0, 100), word("\t", 150, 200)])).toEqual([]);
    const [p] = pages([word("", 0, 100), word(" \u3000", 100, 200), word("御茶ノ水", 250, 500)]);
    expect([p.text, p.startMs, p.durationMs, p.tokens.length]).toEqual(["御茶ノ水", 250, 250, 1]);
  });

  test("does not produce an empty trailing page after the grouping threshold", () => {
    const out = pages([word("江戸", 0, 900), word(" ", 900, 1000)], 500);
    expect(out.map(p => [p.text, p.tokens.length])).toEqual([["江戸", 1]]);
  });

  test("preserves visible separation while keeping blank tokens out of highlights", () => {
    const [p] = pages([word("one", 0, 100), word(" ", 100, 150), word("two", 150, 250)]);
    expect(p.text).toBe("one two");
    expect(p.tokens.map(token => token.text)).toEqual(["one", "two"]);
  });

  test("blank tokens between explicitly split lines do not become a third page", () => {
    const out = pages([word("江戸", 0, 200, true), word(" ", 200, 300), word("明治", 300, 500)]);
    expect(out.map(p => [p.text, p.startMs])).toEqual([["江戸", 0], ["明治", 300]]);
  });

  test("blank tokens still participate in input validation", () => {
    expect(() => pages([word(" ", 100, 200), word("江戸", 20, 50)])).toThrow("chronological");
  });
});
