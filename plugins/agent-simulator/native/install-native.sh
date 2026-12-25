#!/bin/bash
# Run locally when installing on a new Apple Silicon Mac. Nothing downloads
# from the server facet. Pin release asset digests rather than latest.
set -euo pipefail
cd "$(dirname "$0")"
test "$(uname -s):$(uname -m)" = Darwin:arm64
root="$HOME/.local/share/pi-roam-simulator"
umask 077
mkdir -p "$root"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/pi-roam-simulator-install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
asset() {
 local repo=$1 tag=$2 archive=$3 sum=$4
 gh release download "$tag" -R "$repo" -p "$archive" -D "$tmp"
 (cd "$tmp"; printf '%s  %s\n' "$sum" "$archive" | shasum -a 256 -c -)
}
if [[ ! -e "$root/baguette-0.6.1" ]]; then
 asset tddworks/baguette v0.6.1 baguette_v0.6.1_macOS_arm64.tar.gz b56212a9d727692f1f4c4562f1c70788c4f255e5d74e2a38ca52b1e269c68444
 mkdir "$tmp/baguette-0.6.1"
 tar xzf "$tmp/baguette_v0.6.1_macOS_arm64.tar.gz" -C "$tmp/baguette-0.6.1" --strip-components=1
 codesign --verify --deep "$tmp/baguette-0.6.1/Baguette"
 mv "$tmp/baguette-0.6.1" "$root/"
fi
if [[ ! -e "$root/simslim-0.19.0" ]]; then
 asset MobAI-App/simslim v0.19.0 simslim-v0.19.0-macos-arm64.tar.gz 62df7aab1f5800688a030920f208265832a15face4f1ee230b1d4b0dfb45b92f
 tar xzf "$tmp/simslim-v0.19.0-macos-arm64.tar.gz" -C "$tmp" simslim
 codesign --verify "$tmp/simslim"
 install -m755 "$tmp/simslim" "$root/simslim-0.19.0"
fi
"$root/baguette-0.6.1/Baguette" --version
"$root/simslim-0.19.0" version
bash build-encoder.sh
bash install-apksim.sh
