import { createContext, useContext } from "react";

export type ArtifactProps = Readonly<{ filename: string; content: string | Uint8Array }>;
export type EmittedArtifact = ArtifactProps & Readonly<{ frame: number }>;
export type OnArtifact = (artifact: EmittedArtifact) => void | Promise<void>;
export const ArtifactDeclarations = createContext<((artifact: ArtifactProps) => void) | null>(null);

/** Declare a sidecar without adding pixels or writing a file from the composition. */
export function Artifact({ filename, content }: ArtifactProps) {
  const declare = useContext(ArtifactDeclarations);
  if (declare === null) return null;
  const forbiddenPathChar = /[^A-Za-z0-9_.'!&$@=;+,()/-]/;
  const reservedStem = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i;
  if (typeof filename !== "string" || forbiddenPathChar.test(filename) ||
      filename.split("/").some(part => part === "" || part.endsWith(".") || reservedStem.test(part))) {
    throw new Error("Artifact filename must be a portable relative path without empty, . or .. segments");
  }
  if (typeof content !== "string" && !(content instanceof Uint8Array)) {
    throw new Error("Native Artifact supports string or Uint8Array content");
  }
  declare({ filename, content: typeof content === "string" ? content : Uint8Array.from(content) });
  return null;
}
