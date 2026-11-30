#!/bin/sh
set -eu

PROFILE="${PROFILE:-release}"
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
VERSION="${VERSION:-$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/Cargo.toml" | head -n 1)}"
OS=$(uname -s | tr '[:upper:]' '[:lower:]')
ARCH=$(uname -m)

if [ -z "$VERSION" ]; then
  echo "could not determine package version" >&2
  exit 1
fi

BINARY="$ROOT/target/$PROFILE/preview-provenance"
if [ ! -x "$BINARY" ] && [ -x "$BINARY.exe" ]; then
  BINARY="$BINARY.exe"
fi

for required in "$BINARY" "$ROOT/web/dist/index.html" "$ROOT/examples/demo.bundle.json" "$ROOT/examples/demo.finding.json"; do
  if [ ! -e "$required" ]; then
    echo "missing build artifact or package input: $required" >&2
    exit 1
  fi
done

PACKAGE_ROOT="$ROOT/target/portable"
DEST="$PACKAGE_ROOT/preview-provenance-$VERSION-$OS-$ARCH"
mkdir -p "$PACKAGE_ROOT"

case "$DEST" in
  "$PACKAGE_ROOT"/preview-provenance-*) ;;
  *)
    echo "refusing unexpected package destination: $DEST" >&2
    exit 1
    ;;
esac

if [ -e "$DEST" ]; then
  BACKUP="$DEST.pre-existing-$(date +%s)"
  if [ -e "$BACKUP" ]; then
    echo "refusing to replace existing backup: $BACKUP" >&2
    exit 1
  fi
  mv "$DEST" "$BACKUP"
  echo "preserved existing package directory as $BACKUP" >&2
fi

mkdir -p "$DEST/web" "$DEST/examples"
cp "$BINARY" "$DEST/preview-provenance"
cp -R "$ROOT/web/dist" "$DEST/web/dist"
cp "$ROOT/examples/demo.bundle.json" "$DEST/examples/demo.bundle.json"
cp "$ROOT/examples/demo.finding.json" "$DEST/examples/demo.finding.json"
printf '%s\n' "$DEST" > "$PACKAGE_ROOT/latest-path"
printf '%s\n' "$DEST"
