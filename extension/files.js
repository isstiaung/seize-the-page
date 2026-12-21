import { listCaptures, getCapture, deleteCapture, editsChannel } from './db.js';
import { getSettings } from './settings.js';
import { exportImages, makeEditedThumbnail } from './export.js';
import { hasEdits, outputRect } from './edits.js';
import { saveFiles } from './save.js';

const $ = (id) => document.getElementById(id);
const selected = new Set();
let captures = [];

render();

async function render() {
  captures = await listCaptures();
  selected.clear();
  const grid = $('grid');
  grid.replaceChildren();
  for (const c of captures) grid.append(card(c));
  $('empty').hidden = captures.length > 0;
  await summarize();
  syncSelection();
}

function card(c) {
  const el = document.createElement('article');
  el.className = 'card';
  el.dataset.id = c.id;

  const link = document.createElement('a');
  link.href = `capture.html?id=${encodeURIComponent(c.id)}`;
  link.className = 'thumb';
  const img = new Image();
  img.alt = '';
  img.loading = 'lazy';
  setThumb(img, c);
  link.append(img);

  const body = document.createElement('div');
  body.className = 'card-body';
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.setAttribute('aria-label', `Select ${c.title || hostOf(c.url)}`);
  check.addEventListener('change', () => {
    if (check.checked) selected.add(c.id);
    else selected.delete(c.id);
    syncSelection();
  });
  const text = document.createElement('div');
  text.className = 'card-text';
  const title = document.createElement('a');
  title.href = link.href;
  title.className = 'card-title';
  title.textContent = c.title || hostOf(c.url);
  const meta = document.createElement('p');
  meta.className = 'card-meta';
  const shown = outputRect(c);
  const size = `${Math.round(shown.w / c.scale)} × ${Math.round(shown.h / c.scale)}`;
  const parts = c.parts.length > 1 ? ` · ${c.parts.length} images` : '';
  const where = c.title ? `${hostOf(c.url)} · ` : '';
  meta.textContent = `${where}${new Date(c.createdAt).toLocaleString()} · ${size}${parts}`;
  text.append(title, meta);
  body.append(check, text);

  el.append(link, body);
  return el;
}

// Edited captures get their thumbnail drawn with the edits, one at a time and
// only once the card is in view. Until then the card stays blank.
let thumbQueue = Promise.resolve();
const thumbs = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    thumbs.unobserve(target);
    const c = target.capture;
    thumbQueue = thumbQueue.then(async () => {
      if (!target.isConnected || target.capture !== c) return;
      const blob = await makeEditedThumbnail(c);
      if (target.capture === c) target.src = URL.createObjectURL(blob);
    }).catch((err) => console.error(err));
  }
}, { rootMargin: '300px' });

function setThumb(img, c) {
  img.capture = c;
  thumbs.unobserve(img);
  if (hasEdits(c.edits)) {
    img.removeAttribute('src');
    img.loading = 'eager';
    thumbs.observe(img);
  } else {
    img.src = URL.createObjectURL(c.thumb || c.parts[0]);
  }
}

// Edited or deleted in another tab.
editsChannel.onmessage = ({ data }) => {
  const i = captures.findIndex((c) => c.id === data.id);
  if (i < 0) return;
  const el = document.querySelector(`.card[data-id="${CSS.escape(data.id)}"]`);
  if (data.deleted) {
    captures.splice(i, 1);
    selected.delete(data.id);
    el?.remove();
    $('empty').hidden = captures.length > 0;
    summarize();
  } else {
    captures[i] = { ...captures[i], edits: data.edits };
    el?.replaceWith(card(captures[i]));
  }
  syncSelection();
};

function syncSelection() {
  const n = selected.size;
  $('download-selected').disabled = n === 0;
  $('delete-selected').disabled = n === 0;
  $('download-selected').textContent = n ? `Download ${n}` : 'Download';
  $('delete-selected').textContent = n ? `Delete ${n}` : 'Delete';
  $('select-all').checked = n > 0 && n === captures.length;
  $('select-all').indeterminate = n > 0 && n < captures.length;
  for (const box of document.querySelectorAll('.card input[type=checkbox]')) {
    box.checked = selected.has(box.closest('.card').dataset.id);
  }
}

async function summarize() {
  const count = `${captures.length} screenshot${captures.length === 1 ? '' : 's'}`;
  let usage = '';
  try {
    const { usage: bytes } = await navigator.storage.estimate();
    usage = ` · ${formatBytes(bytes)} stored on this computer`;
  } catch {}
  $('summary').textContent = count + usage;
}

$('select-all').addEventListener('change', (e) => {
  selected.clear();
  if (e.target.checked) for (const c of captures) selected.add(c.id);
  syncSelection();
});

$('download-selected').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    const settings = await getSettings();
    const files = [];
    for (const { id } of captures.filter((c) => selected.has(c.id))) {
      // Read it again: it may have been edited since this page opened.
      const c = await getCapture(id);
      if (c) files.push(...(await exportImages(c, settings)));
    }
    await saveFiles(files, settings, { saveAs: false });
  } catch (err) {
    toast(`Couldn't download: ${err.message}`);
  } finally {
    syncSelection();
  }
});

$('delete-selected').addEventListener('click', async () => {
  const n = selected.size;
  if (!confirm(`Delete ${n} screenshot${n === 1 ? '' : 's'}? This can't be undone.`)) return;
  for (const id of selected) await deleteCapture(id);
  toast(`Deleted ${n}`);
  await render();
});

function hostOf(url) {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function formatBytes(n) {
  if (n < 1024 ** 2) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
