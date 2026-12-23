import { getCapture, deleteCapture, editsChannel } from './db.js';
import { getSettings } from './settings.js';
import { exportImages, exportPdf, exportClipboard } from './export.js';
import { saveFiles } from './save.js';
import { createEditor } from './editor.js';
import { hasEdits, outputRect } from './edits.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

let capture;
let settings;
let editor;

init();

async function init() {
  settings = await getSettings();
  const error = params.get('error');
  if (error) return showError(error, params.get('code'));

  capture = await getCapture(params.get('id')).catch(() => null);
  if (!capture) return showError('This screenshot was deleted.', 'missing');

  const host = hostOf(capture.url);
  document.title = `Screenshot · ${capture.title || host}`;
  $('title').textContent = capture.title || host;
  const sub = $('subtitle');
  const link = document.createElement('a');
  link.href = capture.url;
  link.textContent = host;
  link.target = '_blank';
  link.rel = 'noreferrer';
  const size = document.createElement('span');
  size.id = 'size';
  sub.append(link, ' · ', size, ` · ${new Date(capture.createdAt).toLocaleString()}`);
  showSize();

  const notes = [];
  if (capture.visibleOnly) notes.push('Chrome does not let extensions scroll this page, so only the visible part was captured.');
  if (capture.parts.length > 1) notes.push(`This page is very tall, so it was saved as ${capture.parts.length} images stacked top to bottom. Downloads include all of them.`);
  if (capture.stopReason === 'stopped') {
    notes.push('You stopped the capture, so the screenshot ends partway down the page.');
  } else if (capture.stopReason === 'cap') {
    notes.push('This page is extremely long, so the capture stopped after 1,000 screens.');
  } else if (capture.truncated) {
    notes.push(capture.maxScreens
      ? `The page kept loading more as it scrolled, so the capture stopped after ${capture.maxScreens} more screen${capture.maxScreens === 1 ? '' : 's'}. You can change this in Options.`
      : 'The page kept loading more as it scrolled, so the capture stopped after 250 screens.');
  }
  if (notes.length) {
    $('notice').textContent = notes.join(' ');
    $('notice').hidden = false;
  }

  labelButtons();

  // The page images stacked on a sheet, with the editor's layers on top.
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  for (const blob of capture.parts) {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = capture.parts.length > 1 ? 'Part of the page screenshot' : 'Page screenshot';
    img.draggable = false;
    img.addEventListener('click', () => !editor?.editing && toggleZoom());
    sheet.append(img);
  }
  await Promise.all([...sheet.children].map((img) => img.decode().catch(() => {})));
  // Chrome's own "Copy image" and "Save image as" would take the original,
  // with whatever a blur or crop hides.
  sheet.addEventListener('contextmenu', (e) => {
    if (e.target.matches('textarea') || !hasEdits(capture.edits)) return;
    e.preventDefault();
    toast('Use Copy or Download above to include your edits.');
  });
  // The frame is the window onto the sheet: all of it while editing,
  // otherwise just the part a crop keeps.
  const frame = document.createElement('div');
  frame.className = 'frame';
  frame.append(sheet);
  $('stage').append(frame);
  sizeSheet();
  editor = createEditor({ sheet, capture, onChange: editsChanged });
  $('capture-actions').hidden = false;
  if (params.get('edit') === '1') setEditing(true);
}

function showSize() {
  const r = outputRect(capture);
  const cropped = r.w !== capture.width || r.h !== capture.height;
  $('size').textContent = `${Math.round(r.w / capture.scale)} × ${Math.round(r.h / capture.scale)}${cropped ? ' (cropped)' : ''}`;
}

// Every change goes straight to the service worker, which saves them in order
// and finishes even if this tab closes the next moment.
const ME = crypto.randomUUID();
let saving = Promise.resolve();
let unsaved = 0;
function editsChanged(edits) {
  if (!capture) return;
  const { id } = capture;
  capture.edits = edits;
  showSize();
  sizeSheet();
  dropDragFile();
  unsaved++;
  const sent = chrome.runtime.sendMessage({ type: 'save-edits', id, edits, from: ME }).then((res) => {
    if (res?.error) throw new Error(res.error);
  });
  saving = Promise.all([saving, sent])
    .catch((err) => toast(`Couldn't save edits: ${err.message}`))
    .finally(() => unsaved--);
}
addEventListener('beforeunload', (e) => unsaved && e.preventDefault());

// The same capture edited or deleted in another tab.
editsChannel.onmessage = ({ data }) => {
  if (!capture || data.id !== capture.id || data.from === ME) return;
  if (data.deleted) return showDeleted();
  capture.edits = data.edits;
  showSize();
  sizeSheet();
  dropDragFile();
  editor?.load(data.edits);
};

function setEditing(on) {
  // The toolbar sticks just under the header, whatever height it wrapped to.
  $('tools').style.top = `${document.querySelector('.bar').offsetHeight}px`;
  // The editor shows the whole capture, the result only what a crop keeps:
  // scroll by the difference, so the kept part stays where it was on screen.
  const cropTop = () => {
    const c = capture.edits?.crop;
    return c ? (c.y / capture.height) * document.querySelector('.sheet').getBoundingClientRect().height : 0;
  };
  const leaving = on ? 0 : cropTop();
  editor.setEditing(on);
  sizeSheet();
  scrollBy({ top: on ? cropTop() : -leaving, behavior: 'instant' });
  $('edit').setAttribute('aria-pressed', String(on));
}

// Drag out: Chrome can drop a file into Finder, the desktop or another app
// from a DownloadURL. The file must exist before the drag starts, so it is
// made when the pointer comes near the handle.
let dragFile = null;
let dragMaking = null;
let dragVersion = 0;
// Anything that changes the image makes the prepared file outdated, including
// one still being made.
function dropDragFile() {
  dragVersion++;
  const old = dragFile;
  dragFile = null;
  // A drop that just happened may still be reading it.
  if (old) setTimeout(() => URL.revokeObjectURL(old.url), 60_000);
}
function makeDragFile() {
  if (dragFile) return Promise.resolve();
  dragMaking ??= (async () => {
    while (!dragFile && capture) {
      const version = dragVersion;
      const [file] = await exportImages(capture, settings);
      if (version !== dragVersion) continue;
      const type = file.name.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
      dragFile = { url: URL.createObjectURL(file.blob), name: file.name, type };
    }
  })().finally(() => (dragMaking = null));
  return dragMaking;
}
$('drag').addEventListener('pointerenter', () => capture && makeDragFile().catch(() => {}));
$('drag').addEventListener('focus', () => capture && makeDragFile().catch(() => {}));
$('drag').addEventListener('dragstart', (e) => {
  if (!dragFile) {
    e.preventDefault();
    toast('Getting the image ready. Try again in a moment.');
    makeDragFile().catch(() => {});
    return;
  }
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('DownloadURL', `${dragFile.type}:${dragFile.name}:${dragFile.url}`);
  e.dataTransfer.setData('text/uri-list', dragFile.url);
  const img = document.querySelector('.sheet img');
  if (img && !hasEdits(capture.edits)) e.dataTransfer.setDragImage(img, 20, 20);
  if (capture.parts.length > 1 && !capture.edits?.crop) toast('Dragging the first of the images. Download gets all of them.');
});

// Options can change in another tab while this one is open: keep in step.
function labelButtons() {
  const fmt = settings.format === 'jpg' ? 'JPG' : 'PNG';
  document.querySelector('[data-action=download]').textContent = `Download ${fmt}`;
  document.querySelector('[data-action=alt]').textContent = fmt === 'PNG' ? 'JPG' : 'PNG';
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  settings = await getSettings();
  dropDragFile();
  if (capture) labelButtons();
});

const actions = {
  download: () => save(() => exportImages(capture, settings)),
  alt: () => save(() => exportImages(capture, settings, settings.format === 'jpg' ? 'png' : 'jpg')),
  saveAs: () => save(() => exportImages(capture, settings), { saveAs: true }),
  pdf: () => save(async () => [await exportPdf(capture, settings)]),
  async copy() {
    const { blob, partial, scaled } = await exportClipboard(capture, settings.fitCopy);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast(partial ? 'Copied the first image. Use Download to get all of it.' : scaled ? 'Copied (scaled down to fit Google Docs limits)' : 'Copied to clipboard');
  },
  zoom: toggleZoom,
  edit: () => setEditing(!editor.editing),
  async delete() {
    await saving;
    await deleteCapture(capture.id);
    window.close();
    // window.close() is ignored when the tab has history; show the gap instead.
    showDeleted();
  },
};

function showDeleted() {
  editor?.setEditing(false);
  capture = null;
  dropDragFile();
  showError('This screenshot was deleted.', 'missing');
  $('stage').replaceChildren();
  $('capture-actions').hidden = true;
}

async function save(makeFiles, opts) {
  const files = await makeFiles();
  await saveFiles(files, settings, opts);
}

async function run(action, button) {
  if (!capture || !actions[action] || document.body.classList.contains('busy')) return;
  if (action === 'edit' || action === 'zoom') return actions[action]();
  settings = await getSettings();
  if (button) button.disabled = true;
  document.body.classList.add('busy');
  try {
    await actions[action]();
  } catch (err) {
    console.error(err);
    toast(`Couldn't finish: ${err.message}`);
  } finally {
    if (button) button.disabled = false;
    document.body.classList.remove('busy');
  }
}

for (const bar of document.querySelectorAll('.bar, .tools')) {
  bar.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-action]');
    if (button) run(button.dataset.action, button);
  });
}

// ⌘/Ctrl+S downloads, ⇧⌘/Ctrl+S asks where to save, ⌘/Ctrl+C copies.
document.addEventListener('keydown', (e) => {
  if (!capture || e.target.matches?.('input, textarea')) return;
  if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey && editor) {
    e.preventDefault();
    return setEditing(!editor.editing);
  }
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  // Holding the keys down repeats them; one press, one export.
  if (e.repeat || document.body.classList.contains('busy')) {
    if (['s', 'c'].includes(e.key.toLowerCase())) e.preventDefault();
    return;
  }
  const key = e.key.toLowerCase();
  if (key === 's') {
    e.preventDefault();
    if (e.shiftKey) {
      run('saveAs');
    } else {
      run('download');
    }
  } else if (key === 'c' && !e.shiftKey && !String(getSelection())) {
    e.preventDefault();
    run('copy');
  }
});

function toggleZoom() {
  const actual = $('stage').classList.toggle('fit') === false;
  $('zoom').setAttribute('aria-pressed', String(actual));
  sizeSheet();
}

// Fit: as wide as the window allows, up to 1200px and never past actual size.
// Outside the editor, a cropped screenshot shows only the part that is kept.
function sizeSheet() {
  const sheet = document.querySelector('.sheet');
  if (!sheet || !capture) return;
  const frame = sheet.parentElement;
  const c = editor?.editing ? null : capture.edits?.crop;
  const cssW = (c ? c.w : capture.width) / capture.scale;
  frame.style.width = $('stage').classList.contains('fit') ? `min(100%, 1200px, ${cssW}px)` : `${cssW}px`;
  frame.classList.toggle('cropped', !!c);
  frame.style.aspectRatio = c ? `${c.w} / ${c.h}` : '';
  // Percentages of the frame's width, margins included.
  sheet.style.width = c ? `${(capture.width / c.w) * 100}%` : '';
  sheet.style.marginLeft = c ? `${(-c.x / c.w) * 100}%` : '';
  sheet.style.marginTop = c ? `${(-c.y / c.w) * 100}%` : '';
}

function hostOf(url) {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function showError(message, code) {
  document.title = code === 'missing' ? 'Screenshot deleted' : 'Capture failed';
  $('title').textContent = document.title;
  const notice = $('notice');
  notice.replaceChildren(message);
  notice.classList.add('error');
  notice.hidden = false;
  if (code === 'file') {
    const button = document.createElement('button');
    button.className = 'primary';
    button.textContent = 'Open Seize the Page settings';
    button.addEventListener('click', () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Turn on "Allow access to file URLs", then reload the file and capture again.';
    notice.append(hint, button);
  }
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
