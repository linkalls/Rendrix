const svgNamespace = "http://www.w3.org/2000/svg";
const xmlWhitespace = /[\u0009\u000a\u000d\u0020]*/y;
const svgOpen = /<svg(?=[\u0009\u000a\u000d\u0020/>])/y;
const attribute = /([A-Za-z_:][A-Za-z0-9_.:-]*)[\u0009\u000a\u000d\u0020]*=[\u0009\u000a\u000d\u0020]*(?:"([^"<]*)"|'([^'<]*)')/y;

const boxNumber = String.raw`([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)`;
const boxSeparator = String.raw`(?:[\t\n\r ]*,[\t\n\r ]*|[\t\n\r ]+)`;
const viewBox = new RegExp("^" + Array(4).fill(boxNumber).join(boxSeparator) + "$");
const validPixels = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;

function skipSpace(source: string, offset: number) {
  xmlWhitespace.lastIndex = offset;
  xmlWhitespace.exec(source);
  return xmlWhitespace.lastIndex;
}

/** Read standalone SVG image sizing; not a general XML validator or a CSS layout engine. */
export function declaredSvgDimensions(source: string): { width: number; height: number } | undefined {
  let offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (source.startsWith("<?xml ", offset)) {
    const end = source.indexOf("?>", offset);
    if (end < 0) return;
    offset = end + 2;
  }
  offset = skipSpace(source, offset);
  while (source.startsWith("<!--", offset)) {
    const end = source.indexOf("-->", offset + 4);
    if (end < 0) return;
    offset = skipSpace(source, end + 3);
  }
  svgOpen.lastIndex = offset;
  if (!svgOpen.exec(source)) return;
  // Styles can override SVG presentation attributes; do not report those sizes as intrinsic.
  if (/<(?:[\w.-]+:)?style\b|<\?xml-stylesheet\b/i.test(source)) {
    throw new Error("getImageDimensions does not resolve CSS sizing for SVG");
  }
  offset = svgOpen.lastIndex;
  const attrs = new Map<string, string>();
  for (;;) {
    const next = skipSpace(source, offset);
    if (source.startsWith(">", next) || source.startsWith("/>", next)) break;
    attribute.lastIndex = next;
    const match = attribute.exec(source);
    if (next === offset || !match || attrs.has(match[1]!)) {
      throw new Error("getImageDimensions could not read the SVG root attributes");
    }
    attrs.set(match[1]!, match[2] ?? match[3]!);
    offset = attribute.lastIndex;
  }
  if (attrs.get("xmlns") !== svgNamespace || attrs.has("style")) {
    throw new Error("getImageDimensions requires a standalone SVG namespace and no root style");
  }
  function size(name: string) {
    const raw = attrs.get(name)?.trim();
    if (raw === undefined || raw === "100%") return undefined;
    const pixels = Number(raw.match(/^(\d+)(?:px)?$/)?.[1]);
    if (!validPixels(pixels)) {
      throw new Error("getImageDimensions requires explicit positive integer SVG width and height in px, or a supported viewBox");
    }
    return pixels;
  }
  const width = size("width"), height = size("height");
  if (width !== undefined && height !== undefined) return { width, height };
  const box = attrs.get("viewBox")?.trim().match(viewBox);
  const [x, y, boxWidth, boxHeight] = box ? box.slice(1).map(Number) : [];
  if (x === undefined || y === undefined || boxWidth === undefined || boxHeight === undefined ||
      ![x, y, boxWidth, boxHeight].every(value => Number.isFinite(Math.fround(value))) ||
      !(Math.fround(boxWidth) > 0 && Math.fround(boxHeight) > 0) ||
      /(?:^|\s)none(?:$|\s)/.test(attrs.get("preserveAspectRatio") ?? "")) {
    throw new Error("getImageDimensions requires explicit positive integer SVG width and height in px, or a valid aspect-ratio viewBox");
  }
  const aspect = boxWidth / boxHeight;
  // CSS Images default sizing: derive one missing dimension from the ratio,
  // or contain the ratio within the 300×150 CSS px default object size.
  const outWidth = Math.round(width ?? (height === undefined ? Math.min(300, 150 * aspect) : height * aspect));
  const outHeight = Math.round(height ?? (width === undefined ? Math.min(150, 300 / aspect) : width / aspect));
  if (!validPixels(outWidth) || !validPixels(outHeight)) {
    throw new Error("getImageDimensions SVG viewBox produces out-of-range pixel dimensions");
  }
  return { width: outWidth, height: outHeight };
}
