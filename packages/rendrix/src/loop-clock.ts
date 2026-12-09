import { createContext, useContext } from "react";

// Offset from the current iteration to the enclosing Loop's continuous clock.
// This is separate from the sequence-local clock used to select media frames.
export const LoopVolumeOffset = createContext(0);


// The closest loop owns the iteration metadata. Non-looping Sequences and
// Freeze change frame lookup without replacing this structural context.
const LoopIteration = createContext<Readonly<{ durationInFrames: number; iteration: number }> | null>(null);
export const LoopIterationProvider = LoopIteration.Provider;
export const useLoopIteration = () => useContext(LoopIteration);
