#!/bin/sh
# Copies the extension to a stable folder that Chrome loads from, so the
# installed copy doesn't change when you switch git branches.
#   First time: chrome://extensions > Developer mode > Load unpacked > pick the folder.
#   After that: run this, then click the reload arrow on Tallshot's card.
set -e
DEST="${TALLSHOT_INSTALL_DIR:-$HOME/Extensions/tallshot}"
SRC="$(cd "$(dirname "$0")/../extension" && pwd)"
# --delete wipes anything else in DEST, so only ever sync into an empty folder
# or an existing Tallshot install.
if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ] && ! grep -q '"short_name": "Tallshot"' "$DEST/manifest.json" 2>/dev/null; then
  echo "Refusing to install: $DEST is not empty and is not a Tallshot install." >&2
  exit 1
fi
mkdir -p "$DEST"
rsync -a --delete --exclude .DS_Store "$SRC/" "$DEST/"
echo "Installed $(grep '"version"' "$SRC/manifest.json" | tr -d ' ",' | cut -d: -f2) to $DEST"
