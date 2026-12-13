/** Composition frame selection with an exclusive optional end. */
export type FrameRange = { startFrame: number; endFrame?: number };
export type RangeOptions = { startFrame?: number; endFrame?: number; frames?: number };
export type FrameSelection = RangeOptions & { frameRanges?: readonly FrameRange[] };
export function renderFrameRange(options: RangeOptions, durationInFrames: number) {
  const startFrame = options.startFrame ?? 0;
  if (options.frames !== undefined && options.endFrame !== undefined) {
    throw new Error("Choose either frames or endFrame");
  }
  const endFrame = options.endFrame ?? (options.frames === undefined
    ? durationInFrames : startFrame + options.frames);
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame)
    || startFrame < 0 || endFrame <= startFrame || endFrame > durationInFrames || endFrame > 0xffffffff) {
    throw new Error("Render range must be nonempty and inside the composition durationInFrames");
  }
  return { startFrame, endFrame };
}

export function normalizeFrameRanges(options: FrameSelection, duration: number) {
  if (options.frameRanges === undefined) return [renderFrameRange(options, duration)];
  if (!Array.isArray(options.frameRanges) || options.frameRanges.length === 0 ||
    options.startFrame !== undefined || options.endFrame !== undefined || options.frames !== undefined) {
    throw new Error("Use nonempty frameRanges or the single-range options, not both");
  }
  const ranges = options.frameRanges.map(range => {
    if (!range || !Number.isSafeInteger(range.startFrame)) throw new Error("Each frame range requires an integer startFrame");
    return renderFrameRange(range, duration);
  })
    .sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i]!.startFrame < ranges[i - 1]!.endFrame) {
      throw new Error("Frame ranges must not overlap");
    }
  }
  return ranges;
}

