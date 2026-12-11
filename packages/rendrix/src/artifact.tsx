import { createContext, useContext } from "react";

export const ArtifactThumbnail: unique symbol = Symbol.for("rendrix.artifact.thumbnail");
export type ArtifactProps = Readonly<{ filename: string; content: string | Uint8Array | typeof ArtifactThumbnail }>;
export type EmittedArtifact = Readonly<{ filename: string; content: string | Uint8Array; frame: number }>;
export type OnArtifact = (artifact: EmittedArtifact) => void | Promise<void>;
export const ArtifactDeclarations = createContext<((artifact: ArtifactProps) => void) | null>(null);

/** Declare a sidecar without adding pixels or writing a file from the composition. */
export const Artifact = Object.assign(function Artifact({ filename, content }: ArtifactProps) {
  const declare = useContext(ArtifactDeclarations);
  if (declare === null) return null;
  const forbiddenPathChar = /[^A-Za-z0-9_.'!&$@=;+,()/-]/;
  const reservedStem = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i;
  if (typeof filename !== "string" || forbiddenPathChar.test(filename) ||
      filename.split("/").some(part => part === "" || part.endsWith(".") || reservedStem.test(part))) {
    throw new Error("Artifact filename must be a portable relative path without empty, . or .. segments");
  }
  if (typeof content !== "string" && !(content instanceof Uint8Array) && content !== ArtifactThumbnail) {
    throw new Error("Native Artifact supports string, Uint8Array or Artifact.Thumbnail content");
  }
  declare({ filename, content: content instanceof Uint8Array ? Uint8Array.from(content) : content });
  return null;
}, { Thumbnail: ArtifactThumbnail } as const);
