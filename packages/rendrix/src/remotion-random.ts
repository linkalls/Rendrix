export type RandomSeed = number | string | null;

// Mulberry32's output function, using Remotion's seed coercion.
export function random(seed: RandomSeed, extra?: unknown): number {
  if (extra !== undefined) throw new TypeError("random() takes only one argument");
  if (seed === null) return Math.random();
  let value = 0;
  if (typeof seed === "string") {
    for (let index = 0; index < seed.length; index++) {
      value = (Math.imul(31, value) + seed.charCodeAt(index)) | 0;
    }
  } else if (typeof seed === "number") {
    value = seed * 1e10;
  } else {
    throw new Error("random() argument must be a number or a string");
  }
  value += 0x6d2b79f5;
  const mixed = Math.imul(value ^ (value >>> 15), value | 1);
  const scrambled = mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
  return ((scrambled ^ (scrambled >>> 14)) >>> 0) / 0x100000000;
}
