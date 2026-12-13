#!/usr/bin/env bash
# Build a functional, compressed macOS installer without depending on Finder
# automation. Finder AppleEvents can time out in CI and on locked desktops; they
# only affect cosmetic icon placement, not the mounted image or installation.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: $0 <output.dmg> <Gajae Desktop.app> [volume-name]" >&2
  exit 2
fi

OUTPUT="$1"
APP="$2"
VOLUME_NAME="${3:-Gajae Desktop}"
if [[ ! -d "$APP" || "${APP##*/}" != *.app ]]; then
  echo "Application bundle not found: $APP" >&2
  exit 2
fi

mkdir -p "$(dirname "$OUTPUT")"
OUTPUT="$(cd "$(dirname "$OUTPUT")" && pwd)/$(basename "$OUTPUT")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/gajae-dmg.XXXXXX")"
DEVICE=""
cleanup() {
  if [[ -n "$DEVICE" ]]; then
    hdiutil detach "$DEVICE" -force >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

APP_SIZE_MB="$(du -sm "$APP" | awk '{print $1}')"
IMAGE_SIZE_MB=$((APP_SIZE_MB + APP_SIZE_MB / 5 + 256))
STAGING="$WORK/Gajae Desktop.rw.dmg"
echo "Creating ${IMAGE_SIZE_MB} MB writable image for ${APP_SIZE_MB} MB application..."
# APFS preserves the exact Unicode filenames inside signed app bundles. HFS+
# normalizes decomposed Hangul names in node_modules/.bin, which invalidates
# the sealed CodeResources even though the copied bytes are otherwise intact.
hdiutil create -quiet -size "${IMAGE_SIZE_MB}m" -fs APFS -volname "$VOLUME_NAME" -type UDIF -ov "$STAGING"

MOUNT_POINT="$WORK/mount"
mkdir -p "$MOUNT_POINT"
ATTACH_OUTPUT="$(hdiutil attach -nobrowse -noverify -readwrite -mountpoint "$MOUNT_POINT" "$STAGING")"
DEVICE="$MOUNT_POINT"
REAL_MOUNT_POINT="$(cd "$MOUNT_POINT" && pwd -P)"
VOLUME_DEVICE="$(printf '%s\n' "$ATTACH_OUTPUT" | awk 'NF >= 3 && $1 ~ /^\/dev\/disk[0-9]+s[0-9]+$/ { print $1; exit }')"
if [[ -z "$VOLUME_DEVICE" ]] || ! mount | grep -Fq " on $REAL_MOUNT_POINT ("; then
  echo "Could not mount temporary disk image:" >&2
  printf '%s\n' "$ATTACH_OUTPUT" >&2
  exit 1
fi

echo "Copying application to $MOUNT_POINT..."
ditto "$APP" "$MOUNT_POINT/$(basename "$APP")"
ln -s /Applications "$MOUNT_POINT/Applications"

# If the source bundle has a complete signature envelope, preserve and verify
# it after the copy. CI's intentionally unsigned preview bundles have no
# _CodeSignature directory and are validated by the packaged-runtime smoke.
if [[ -d "$APP/Contents/_CodeSignature" ]]; then
  codesign --verify --deep --strict "$APP"
  codesign --verify --deep --strict "$MOUNT_POINT/$(basename "$APP")"
fi

# Do not make a release depend on Finder's AppleEvent responsiveness. The
# Applications shortcut and app bundle are the complete installation layout.
echo "Skipping optional Finder window cosmetics; installer contents are complete."
sync
if ! hdiutil detach "$DEVICE" >/dev/null 2>&1; then
  echo "Staging volume is busy; retrying forced detach..." >&2
  hdiutil detach -force "$DEVICE"
fi
DEVICE=""

rm -f "$OUTPUT"
echo "Compressing and verifying $OUTPUT..."
hdiutil convert "$STAGING" -format UDZO -imagekey zlib-level=9 -o "$OUTPUT"
hdiutil verify "$OUTPUT"
echo "Created $(du -h "$OUTPUT" | awk '{print $1}') DMG: $OUTPUT"
