/** Broadcast clocks accepted as exact strings; decimal aliases are deliberately ambiguous. */
export type ExactNtscFps = "24000/1001" | "30000/1001" | "60000/1001";
export type LocalFrameRate = number | ExactNtscFps;

export function isExactNtscFps(value: unknown): value is ExactNtscFps {
  return value === "24000/1001" || value === "30000/1001" || value === "60000/1001";
}

export function localFrameRate(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 240) {
    return { numerator: value, denominator: 1 };
  }
  if (isExactNtscFps(value)) return { numerator: Number(value.split("/")[0]), denominator: 1001 };
  return undefined;
}
