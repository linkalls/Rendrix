import { createNoise2D, createNoise3D, createNoise4D } from "simplex-noise";
import { random } from "./remotion-random";

type Seed = string | number;
const seedLimit = 16;
const maxCachedSeedLength = 1024;

function seeded<T>(make: (pick: () => number) => T, fold: boolean) {
  const table = new Map<Seed, T>();
  return (seed: Seed) => {
    if (typeof seed !== "string" && !Number.isFinite(seed)) throw new TypeError("Noise seed must be a string or finite number");
    const cacheable = typeof seed !== "string" || seed.length <= maxCachedSeedLength;
    if (cacheable) {
      const previous = table.get(seed);
      if (previous !== undefined) return previous;
    }
    // The pinned Remotion 3D and 4D helpers fold the original seed twice.
    // The factory receives the same pseudorandom number for every shuffle step.
    const first = random(seed);
    const pick = fold ? random(first) : first;
    const noise = make(() => pick);
    if (cacheable) {
      if (table.size === seedLimit) {
        const oldest = table.keys().next();
        if (!oldest.done) table.delete(oldest.value);
      }
      table.set(seed, noise);
    }
    return noise;
  };
}

const at2D = seeded(createNoise2D, false);
const at3D = seeded(createNoise3D, true);
const at4D = seeded(createNoise4D, true);
const finiteCoordinates = () => new TypeError("Noise coordinates must be finite numbers");

export function noise2D(seed: Seed, x: number, y: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw finiteCoordinates();
  return at2D(seed)(x, y);
}

export function noise3D(seed: Seed, x: number, y: number, z: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw finiteCoordinates();
  return at3D(seed)(x, y, z);
}

export function noise4D(seed: Seed, x: number, y: number, z: number, w: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(w)) throw finiteCoordinates();
  return at4D(seed)(x, y, z, w);
}
