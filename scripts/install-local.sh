#!/bin/sh
# Copies the extension to a stable folder that Chrome loads from, so the
# installed copy doesn't change when you switch git branches.
#   First time: chrome://extensions > Developer mode > Load unpacked > pick the folder.
#   After that: run this, then click the reload arrow on Tallshot's card.
set -e
DEST="${TALLSHOT_INSTALL_DIR:-$HOME/Extensions/tallshot}"
SRC="$(cd "$(dirname "$0")/../extension" && pwd)"
mkdir -p "$DEST"
rsync -a --delete --exclude .DS_Store "$SRC/" "$DEST/"
echo "Installed $(grep '"version"' "$SRC/manifest.json" | tr -d ' ",' | cut -d: -f2) to $DEST"
