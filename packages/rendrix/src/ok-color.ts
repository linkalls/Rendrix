// Color 4 Oklab/OKLCH syntax and the published D65 Oklab transform.
// https://www.w3.org/TR/css-color-4/#ok-lab
// https://bottosson.github.io/posts/oklab/
const decimal = String.raw`[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)`;
const lightness = `(?:none|${decimal}%?)`;
const angle = `(?:none|${decimal}(?:deg|grad|rad|turn)?)`;
const oklab = new RegExp(String.raw`^oklab\(\s*(${lightness})\s+(${lightness})\s+(${lightness})(?:\s*/\s*(${lightness}))?\s*\)$`, "i");
const oklch = new RegExp(String.raw`^oklch\(\s*(${lightness})\s+(${lightness})\s+(${angle})(?:\s*/\s*(${lightness}))?\s*\)$`, "i");

function component(value: string, hundredPercent: number, fallback = 0) {
  if (value === "none") return fallback;
  return value.endsWith("%") ? Number(value.slice(0, -1)) * (hundredPercent / 100) : Number(value);
}

function radians(value: string) {
  if (value === "none") return 0;
  const amount = Number.parseFloat(value);
  if (value.endsWith("turn")) return (amount % 1) * Math.PI * 2;
  if (value.endsWith("grad")) return (amount % 400) * Math.PI / 200;
  if (value.endsWith("rad")) return amount % (Math.PI * 2);
  return (amount % 360) * Math.PI / 180;
}

function byteFromLinear(component: number) {
  if (component <= 0) return 0;
  if (component >= 1) return 255;
  const encoded = component <= 0.0031308 ? 12.92 * component : 1.055 * component ** (1 / 2.4) - 0.055;
  return Math.round(255 * encoded);
}

/** Parse a scoped OK color and clip converted sRGB channels, without gamut mapping. */
export function parseOkColor(value: string) {
  const input = value.trim().toLowerCase();
  const polar = input.startsWith("oklch(");
  const match = (polar ? oklch : oklab).exec(input);
  if (!match) return null;
  const L = component(match[1]!, 1);
  const componentA = component(match[2]!, 0.4);
  const componentB = polar ? radians(match[3]!) : component(match[3]!, 0.4);
  const alpha = component(match[4] ?? "none", 1, 1);
  // Avoid nonfinite or overflow-prone coordinates. Normal CSS ranges are much smaller.
  if (![L, componentA, componentB, alpha].every(v => Number.isFinite(v) && Math.abs(v) <= 1e6)) return null;
  const a = polar ? componentA * Math.cos(componentB) : componentA;
  const b = polar ? componentA * Math.sin(componentB) : componentB;
  const lms = [
    (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    (L - 0.0894841775 * a - 1.2914855480 * b) ** 3,
  ] as const;
  const channel = (x: number, y: number, z: number) => byteFromLinear(x * lms[0] + y * lms[1] + z * lms[2]);
  return {
    r: channel(4.0767416621, -3.3077115913, 0.2309699292),
    g: channel(-1.2684380046, 2.6097574011, -0.3413193965),
    b: channel(-0.0041960863, -0.7034186147, 1.7076147010),
    a: Math.round(255 * Math.max(0, Math.min(1, alpha))),
  };
}
