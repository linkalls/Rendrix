/** Resolve a Remotion source-frame duration to the native exclusive trim end. */
export function mediaTrimEnd(start: number, end: number | undefined, duration: number | undefined) {
  if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end <= start))) {
    throw new Error("Remotion media requires a nonnegative trim start and an end after the start");
  }
  if (duration === undefined) return end;
  const durationEnd = start + duration;
  if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isSafeInteger(durationEnd)) {
    throw new Error("Remotion media durationInFrames must be a positive integer within the safe frame range");
  }
  return end === undefined ? durationEnd : Math.min(end, durationEnd);
}
