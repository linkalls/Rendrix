#!/usr/bin/env bash
set -euo pipefail

# Keep complete downloads from the first attempt. Do not retry apt while dpkg
# might be unpacking: only the download-only phase can be interrupted/retried.
archives="$(mktemp -d)"
trap 'sudo rm -rf -- "$archives"' EXIT
chmod 0755 "$archives"  # apt's _apt user needs to traverse this directory.
apt_options=(
  -o "Dir::Cache::archives=$archives"
  -o Acquire::Retries=1
  -o Acquire::http::Timeout=30
  -o Acquire::https::Timeout=30
)
packages=(ffmpeg fonts-ipafont-gothic)
sudo timeout --kill-after=10s 120s apt-get "${apt_options[@]}" update
download() {
  sudo timeout --kill-after=10s 165s apt-get "${apt_options[@]}" --download-only install -y --no-install-recommends "${packages[@]}"
}
if download; then
  :
else
  status=$?
  printf 'Media package download exited %s; retrying once with the same archive cache.\n' "$status" >&2
  download
fi

# All network access for these packages was in the download step.
sudo timeout --kill-after=10s 90s apt-get "${apt_options[@]}" --no-download install -y --no-install-recommends "${packages[@]}"
ffmpeg -version
ffprobe -version
test -r /usr/share/fonts/opentype/ipafont-gothic/ipag.ttf
