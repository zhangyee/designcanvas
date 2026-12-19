#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "$0")/.." && pwd)"
output_file="${1:-$repo_dir/packages/cli/dist/designcanvas-webkit-capture}"
if [[ "$(uname -s)" != Darwin ]]; then
  printf '%s\n' 'WebKit capture requires the macOS build tools.' >&2
  exit 1
fi

output_dir="$(dirname "$output_file")"
mkdir -p "$output_dir"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/designcanvas-webkit-build.XXXXXX")"
staging_dir="$(mktemp -d "$output_dir/.designcanvas-webkit-build.XXXXXX")"
trap 'rm -rf "$build_dir" "$staging_dir"' EXIT
for arch in arm64 x86_64; do
  flags=(--package-path "$repo_dir/packages/native-exporter" --scratch-path "$build_dir/$arch" --triple "$arch-apple-macosx14.0" -c release)
  xcrun swift build "${flags[@]}" --product designcanvas-webkit-capture
  binary_dir="$(xcrun swift build "${flags[@]}" --show-bin-path)"
  cp "$binary_dir/designcanvas-webkit-capture" "$build_dir/$arch-capture"
done
xcrun lipo -create "$build_dir/arm64-capture" "$build_dir/x86_64-capture" -output "$staging_dir/capture"
for arch in arm64 x86_64; do
  xcrun lipo "$staging_dir/capture" -verify_arch "$arch"
done
codesign --force --sign - --timestamp=none "$staging_dir/capture"
codesign --verify --strict "$staging_dir/capture"
mv -f "$staging_dir/capture" "$output_file"
