export type EdgeCrop = {
  cropLeft?: number;
  cropRight?: number;
  cropTop?: number;
  cropBottom?: number;
};

/** Clip the painted box in place without changing layout or transform origin. */
export function edgeCropPath(label: string, {
  cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0,
}: EdgeCrop): string | undefined {
  if (cropLeft === 0 && cropRight === 0 && cropTop === 0 && cropBottom === 0) return undefined;
  if ([cropLeft, cropRight, cropTop, cropBottom].some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
    throw new Error(label + " crop ratios must be finite numbers between 0 and 1");
  }
  // Opposing overlaps have zero area, not a mirrored rectangle.
  const l = cropLeft * 100, t = cropTop * 100;
  const r = Math.max(l, (1 - cropRight) * 100), b = Math.max(t, (1 - cropBottom) * 100);
  return `polygon(${l}% ${t}%, ${r}% ${t}%, ${r}% ${b}%, ${l}% ${b}%)`;
}
