#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out="${1:-docs/demo}"
mkdir -p "$out"
bun run render examples/readme-tour/tour.tsx --renderer cpu \
  --source-chapters examples/readme-tour/chapters.json \
  --captions examples/readme-tour/captions.vtt --embed-captions eng \
  --out "$out/rendrix-tour.mp4"
"${RENDRIX_FFMPEG:-ffmpeg}" -hide_banner -v error -y -filter_complex_threads 1 \
  -i "$out/rendrix-tour.mp4" -an -filter_complex \
  'fps=10,scale=480:-1:flags=lanczos,split[v][p];[p]palettegen=max_colors=96[pal];[v][pal]paletteuse=dither=bayer:bayer_scale=4' \
  -loop 0 "$out/rendrix-tour.gif"
