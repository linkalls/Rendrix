import { createContext } from "react";

// Offset from the current iteration to the enclosing Loop's continuous clock.
// This is separate from the sequence-local clock used to select media frames.
export const LoopVolumeOffset = createContext(0);
