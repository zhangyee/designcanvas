#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "$0")/.." && pwd)"
if [[ "$(uname -s)" != Darwin ]]; then
  printf '%s\n' 'Universal exporter build requires macOS and the Apple SDK.' >&2
  exit 1
fi
for native_tool in swift xcrun lipo codesign; do
  command -v "$native_tool" >/dev/null || { printf 'Missing native build tool: %s\n' "$native_tool" >&2; exit 1; }
done
native_build_dir="$(mktemp -d "${TMPDIR:-/tmp/}designcanvas-native.XXXXXX")"
trap 'rm -rf "$native_build_dir"' EXIT
native_stage_dir="$repo_dir/packages/cli/.native"
mkdir -p "$native_stage_dir"
for native_arch in arm64 x86_64; do
  swift build --package-path "$repo_dir/packages/native-exporter" --scratch-path "$native_build_dir/$native_arch" -c release --triple "$native_arch-apple-macosx14.0" --product designcanvas-exporter
  native_binary_dir="$(swift build --package-path "$repo_dir/packages/native-exporter" --scratch-path "$native_build_dir/$native_arch" -c release --triple "$native_arch-apple-macosx14.0" --show-bin-path)"
  cp "$native_binary_dir/designcanvas-exporter" "$native_build_dir/$native_arch-exporter"
  lipo "$native_build_dir/$native_arch-exporter" -verify_arch "$native_arch"
done
lipo -create "$native_build_dir/arm64-exporter" "$native_build_dir/x86_64-exporter" -output "$native_build_dir/designcanvas-exporter"
codesign --force --sign - --timestamp=none "$native_build_dir/designcanvas-exporter"
for native_arch in arm64 x86_64; do
  lipo "$native_build_dir/designcanvas-exporter" -verify_arch "$native_arch"
done
codesign --verify --strict --verbose=2 "$native_build_dir/designcanvas-exporter"
codesign -d --verbose=4 "$native_build_dir/designcanvas-exporter" 2>&1 | awk '/Signature=adhoc/ {found=1} END {exit !found}'
chmod 755 "$native_build_dir/designcanvas-exporter"
cp "$native_build_dir/designcanvas-exporter" "$native_stage_dir/.designcanvas-exporter.tmp"
mv "$native_stage_dir/.designcanvas-exporter.tmp" "$native_stage_dir/designcanvas-exporter"
printf '%s\n' 'Universal arm64+x86_64 exporter staged; ad-hoc signature verified.'
