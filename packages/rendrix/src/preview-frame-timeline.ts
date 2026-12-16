/** Compact, zero-based playback order for sorted, disjoint, nonempty source ranges. */
export function createPreviewFrameTimeline(ranges: readonly { startFrame: number; endFrame: number }[]) {
  let length = 0;
  const segments = ranges.map(range => {
    const offset = length;
    length += range.endFrame - range.startFrame;
    return { ...range, offset, next: length };
  });
  return {
    length,
    toIndex(source: number): number | undefined {
      if (!Number.isSafeInteger(source)) return;
      const segment = segments.find(range => source >= range.startFrame && source < range.endFrame);
      if (segment) return segment.offset + source - segment.startFrame;
    },
    toSource(index: number): number {
      const segment = segments.find(range => index >= range.offset && index < range.next);
      if (!Number.isSafeInteger(index) || !segment) throw new RangeError("Preview index is outside the kept frames");
      return segment.startFrame + index - segment.offset;
    },
  };
}
