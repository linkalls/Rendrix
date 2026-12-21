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
# The hosted Ubuntu image also ships unrelated vendor repositories (e.g.
# Microsoft tooling). This install only needs packages from Ubuntu. Narrow
# the transaction's sources without modifying /etc or disabling verification.
if [[ "${GITHUB_ACTIONS:-}" == true && -r /etc/apt/sources.list.d/ubuntu.sources ]]; then
  apt_options+=(
    -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources
    -o Dir::Etc::sourceparts=-
  )
fi
packages=("$@")
if (( ${#packages[@]} == 0 )); then
  packages=(ffmpeg fonts-ipafont-gothic)
fi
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
for package in "${packages[@]}"; do
  if [[ "$package" == fonts-ipafont-gothic ]]; then
    test -r /usr/share/fonts/opentype/ipafont-gothic/ipag.ttf
  fi
done
