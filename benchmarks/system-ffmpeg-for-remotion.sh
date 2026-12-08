#!/usr/bin/env bash
# Ubuntu's FFmpeg lacks the optional vendor AAC encoder. Match Rendrix's
# native AAC encoder and bitrate, without modifying the compositor or inputs.
set -euo pipefail
args=()
use_native_aac=0
for arg in "$@"; do
  if [[ "$arg" == libfdk_aac ]]; then use_native_aac=1; fi
done
while (( $# )); do
  if (( use_native_aac )) && [[ "$1" == "-c:a" && "${2-}" == libfdk_aac ]]; then
    args+=("-c:a" "aac")
    shift 2
  elif (( use_native_aac )) && [[ "$1" == "-cutoff" && "${2-}" =~ ^[0-9]+$ ]]; then
    shift 2
  else
    args+=("$1")
    shift
  fi
done
exec ffmpeg "${args[@]}"
