import type { CSSProperties } from "react";

export interface FuriganaProps {
  children: string;
  reading: string;
  /** CSS font size for the reading, relative to the base by default. */
  readingSize?: CSSProperties["fontSize"];
  /** CSS spacing between the reading and its base. */
  gap?: CSSProperties["marginBottom"];
  readingColor?: CSSProperties["color"];
}

/** A single, unbreakable horizontal reading/base pair. */
export function Furigana({
  children, reading, readingSize = "0.5em", gap = "0.08em", readingColor,
}: FuriganaProps) {
  return <span style={{
    display: "inline-flex", flexDirection: "column", alignItems: "center",
    verticalAlign: "bottom", whiteSpace: "nowrap",
  }}>
    <span aria-hidden="true" style={{
      fontSize: readingSize, lineHeight: 1.1, marginBottom: gap, color: readingColor,
    }}>{reading}</span>
    <span>{children}</span>
  </span>;
}
