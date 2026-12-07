const svgNamespace = "http://www.w3.org/2000/svg";
const xmlWhitespace = /[\u0009\u000a\u000d\u0020]*/y;
const svgOpen = /<svg(?=[\u0009\u000a\u000d\u0020/>])/y;
const attribute = /([A-Za-z_:][A-Za-z0-9_.:-]*)[\u0009\u000a\u000d\u0020]*=[\u0009\u000a\u000d\u0020]*(?:"([^"<]*)"|'([^'<]*)')/y;

function skipSpace(source: string, offset: number) {
  xmlWhitespace.lastIndex = offset;
  xmlWhitespace.exec(source);
  return xmlWhitespace.lastIndex;
}

/** Read the declared size of a standalone SVG; not a substitute for XML validation or CSS sizing. */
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
    const value = attrs.get(name)?.trim().match(/^(\d+)(?:px)?$/)?.[1];
    const pixels = Number(value);
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > 0xffffffff) {
      throw new Error("getImageDimensions requires explicit positive integer SVG width and height in px");
    }
    return pixels;
  }
  return { width: size("width"), height: size("height") };
}
