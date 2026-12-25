#!/bin/bash
# Local install only. Run once; the Pi server never fetches or updates code.
set -euo pipefail
test "$(uname -s):$(uname -m)" = Darwin:arm64
umask 077
root="$HOME/.local/share/pi-roam-simulator"
target="$root/apksim-0.105.0"
asset=apksim-0.105.0-macos-arm64.tar.gz
sum=072e066ab9b8d5e5e381006cb3c7054a2636a505054d7f205a36857d79d45b14
mkdir -p "$root"
verify() {
 test -x "$1/apksim" && test -x "$1/work/jre/bin/java" && test -x "$1/work/runtime/apksim-client" || return 1
 while IFS= read -r -d '' bin; do
  codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "KSK3H9YSXD"' "$bin" || return 1
 done < <(find "$1/work" -type f \( -name '*.dylib' -o -name java -o -name apksim-shell -o -name apksim-client \) -print0)
}
if [[ ! -e "$target" ]]; then
 temp=$(mktemp -d "$root/.install-apk.XXXXXX")
 trap 'rm -rf -- "$temp"' EXIT
 if [[ $# -eq 0 ]]; then
  gh release download v0.105.0 -R aglose/apksim -p "$asset" -D "$temp"
 else
  cp "$1" "$temp/$asset"
 fi
 (cd "$temp";printf '%s  %s\n' "$sum" "$asset"|shasum -a 256 -c -)
 tar -xzf "$temp/$asset" -C "$temp"
 tree="$temp/apksim-0.105.0-macos-arm64"
 verify "$tree"
 test ! -e "$target"
 mv "$tree" "$target"
else
 verify "$target"
fi
echo 'apksim 0.105.0 · verified'
