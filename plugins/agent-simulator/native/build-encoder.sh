#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
dir="$HOME/.local/share/pi-roam-simulator"
prefix="${JPEG_TURBO_ROOT:-/opt/homebrew/opt/jpeg-turbo}"
mkdir -p -m 700 "$dir"
test -f "$prefix/include/turbojpeg.h" || { echo "Missing jpeg-turbo headers: $prefix" >&2; exit 1; }
clang -std=c17 -O3 -Wall -Werror -I"$prefix/include" encoder.c -L"$prefix/lib" -lturbojpeg -o "$dir/encode.new"
mv "$dir/encode.new" "$dir/encode"
clang -O2 -Wall -Werror footprint.c -o "$dir/footprint.new"
mv "$dir/footprint.new" "$dir/footprint"
clang -O2 -Wall -Werror apk-host.c -o "$dir/apk-host.new"
mv "$dir/apk-host.new" "$dir/apk-host"
xcrun swiftc -swift-version 5 -O ../viewer/main.swift -o "$dir/viewer.new"
mv "$dir/viewer.new" "$dir/viewer"
