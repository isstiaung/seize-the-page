#!/bin/sh
# Copies the extension to a stable folder that Chrome loads from, so the
# installed copy doesn't change when you switch git branches.
#   First time: chrome://extensions > Developer mode > Load unpacked > pick the folder.
#   After that: run this, then click the reload arrow on Seize the Page's card.
set -e
SRC="$(cd "$(dirname "$0")/../extension" && pwd)"
# The pinned public key: an install of this extension has the same one.
KEY="$(grep '"key"' "$SRC/manifest.json" | cut -d'"' -f4)"
is_ours() { grep -qF "$KEY" "$1/manifest.json" 2>/dev/null; }

DEST="${SEIZE_INSTALL_DIR:-${TALLSHOT_INSTALL_DIR:-}}"
if [ -z "$DEST" ]; then
  DEST="$HOME/Extensions/seize-the-page"
  # Installed before the rename? Keep updating that folder: Chrome loads it
  # from there, and moving it would mean loading it again.
  if [ ! -e "$DEST" ] && is_ours "$HOME/Extensions/tallshot"; then
    DEST="$HOME/Extensions/tallshot"
  fi
fi
# --delete wipes anything else in DEST, so only ever sync into an empty folder
# or an existing install of this extension.
if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ] && ! is_ours "$DEST"; then
  echo "Refusing to install: $DEST is not empty and is not a Seize the Page install." >&2
  exit 1
fi
mkdir -p "$DEST"
rsync -a --delete --exclude .DS_Store "$SRC/" "$DEST/"
echo "Installed $(grep '"version"' "$SRC/manifest.json" | tr -d ' ",' | cut -d: -f2) to $DEST"
