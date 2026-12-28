#!/usr/bin/env bash
set -euo pipefail

# Run on macOS with Icon Composer installed alongside Xcode. This generates
# native renders for the Dock picker, its thumbnails, and the white fallback.
root=$(cd "$(dirname "$0")/.." && pwd)
renderer="${ICON_COMPOSER_TOOL:-/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool}"
preview_dir="$root/build/icon-source/app-icon-previews"
thumbnail_dir="$root/web/src/assets/app-icons"
mkdir -p "$preview_dir" "$thumbnail_dir"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bun "$root/scripts/theme-icon-sources.ts" "$tmp"

for source in "$tmp"/*.icon white blue charcoal; do
  appearance=$(basename "$source" .icon)
  preview="$tmp/$appearance.png"
  rendition=Default
  case "$appearance" in
    white|blue|charcoal)
      source="$root/build/icon-source/Ponder.icon"
      preview="$preview_dir/$appearance.png"
      if [[ "$appearance" == blue ]]; then
        source="$root/build/icon-source/Ponder-blue.icon"
      elif [[ "$appearance" == charcoal ]]; then
        rendition=Dark
      fi
      ;;
  esac
  "$renderer" "$source" --export-image \
    --output-file "$preview" \
    --platform macOS --rendition "$rendition" --width 1024 --height 1024 --scale 1
  output="$root/build/appicon-$appearance-macos.png"
  if [[ "$appearance" == white ]]; then
    output="$root/build/appicon-macos.png"
    cp "$preview" "$root/build/appicon.png"
    cp "$preview" "$root/build/icon-source/Ponder-default-preview.png"
  fi
  sips -z 824 824 "$preview" --out "$output" >/dev/null
  sips -p 1024 1024 "$output" >/dev/null
  sips -z 128 128 "$preview" --out "$thumbnail_dir/$appearance.png" >/dev/null
done
