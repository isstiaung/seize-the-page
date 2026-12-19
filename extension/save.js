// Saves files to disk. With the optional "downloads" permission, files go
// through chrome.downloads, which allows a subfolder and the Save As dialog.
// Without it, extension pages fall back to a plain <a download> link.
import { sanitizeDirectory } from './settings.js';

export function hasDownloadsPermission() {
  return chrome.permissions.contains({ permissions: ['downloads'] });
}

// files: [{ blob, name }]
export async function saveFiles(files, settings, { saveAs = settings.saveAs } = {}) {
  const canUseApi = await hasDownloadsPermission();
  if (!canUseApi) {
    if (typeof document === 'undefined') throw new Error('Auto-download needs the Downloads permission. Turn it on in Tallshot options.');
    for (const [i, f] of files.entries()) {
      // Spread them out so Chrome treats them as separate downloads.
      if (i) await new Promise((r) => setTimeout(r, 300));
      anchorDownload(f.blob, f.name);
    }
    return;
  }
  const dir = sanitizeDirectory(settings.directory);
  // A Save As dialog for each of several files is more annoying than useful.
  const askWhere = saveAs && files.length === 1;
  for (const f of files) {
    const url = await blobUrl(f.blob);
    try {
      await chrome.downloads.download({
        url,
        filename: dir ? `${dir}/${f.name}` : f.name,
        saveAs: askWhere,
        conflictAction: 'uniquify',
      });
    } finally {
      if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    }
  }
}

function anchorDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}

// Service workers have no URL.createObjectURL, so they hand over a data URL.
async function blobUrl(blob) {
  if (typeof URL.createObjectURL === 'function') return URL.createObjectURL(blob);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(bin)}`;
}
