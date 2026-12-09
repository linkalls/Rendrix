export const times = [0, 8, 20] as const;
export const shapes = [
  "m20 16 h69 v58 h-69 z m17 13 h22 v21 h-22 z",
  "M29 11 Q55 2 103 23 L89 84 15 78 Z M48 29 L72 34 73 60 41 55 Z",
  "M16 34 L85 9 Q101 31 99 71 L29 90 Z M44 38 L77 32 74 61 49 65 Z",
] as const;
export const keyframeOptions = {
  posterize: 2,
  extrapolateLeft: "clamp",
  extrapolateRight: "wrap",
  easing: [(t: number) => t * t, (t: number) => t * (2 - t)],
} as const;
