export const audioComposition = { width: 1280, height: 720, fps: 30, durationInFrames: 600 };
export const cues = [
  { name: "cue-440.wav", frequency: 440, from: 60, duration: 150, volume: 0.65 },
  { name: "cue-660.wav", frequency: 660, from: 330, duration: 150, volume: 0.55 },
] as const;
