import { getCapture, deleteCapture } from './db.js';
import { getSettings } from './settings.js';
import { exportImages, exportPdf, exportClipboard } from './export.js';
import { saveFiles } from './save.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

let capture;
let settings;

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
  const cssW = Math.round(capture.width / capture.scale);
  const cssH = Math.round(capture.height / capture.scale);
  sub.append(link, ` · ${cssW} × ${cssH} · ${new Date(capture.createdAt).toLocaleString()}`);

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

  for (const blob of capture.parts) {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = capture.parts.length > 1 ? 'Part of the page screenshot' : 'Page screenshot';
    img.addEventListener('click', toggleZoom);
    $('stage').append(img);
  }
  $('capture-actions').hidden = false;
}

// Options can change in another tab while this one is open: keep in step.
function labelButtons() {
  const fmt = settings.format === 'jpg' ? 'JPG' : 'PNG';
  document.querySelector('[data-action=download]').textContent = `Download ${fmt}`;
  document.querySelector('[data-action=alt]').textContent = fmt === 'PNG' ? 'JPG' : 'PNG';
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  settings = await getSettings();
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
  async delete() {
    await deleteCapture(capture.id);
    window.close();
    // window.close() is ignored when the tab has history; show the gap instead.
    showError('This screenshot was deleted.', 'missing');
    $('stage').replaceChildren();
    $('capture-actions').hidden = true;
  },
};

async function save(makeFiles, opts) {
  const files = await makeFiles();
  await saveFiles(files, settings, opts);
}

async function run(action, button) {
  if (!capture || !actions[action] || document.body.classList.contains('busy')) return;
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

document.querySelector('.bar').addEventListener('click', (e) => {
  const button = e.target.closest('button[data-action]');
  if (button) run(button.dataset.action, button);
});

// ⌘/Ctrl+S downloads, ⇧⌘/Ctrl+S asks where to save, ⌘/Ctrl+C copies.
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || !capture) return;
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
  const stage = $('stage');
  const actual = stage.classList.toggle('fit') === false;
  $('zoom').setAttribute('aria-pressed', String(actual));
  for (const img of stage.querySelectorAll('img')) {
    img.style.width = actual ? `${capture.width / capture.scale}px` : '';
  }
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
