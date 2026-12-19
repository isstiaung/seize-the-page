import { getSettings, setSettings, formatFilename, DEFAULTS } from './settings.js';
import { hasDownloadsPermission } from './save.js';

const form = document.querySelector('main.form');
const $ = (id) => document.getElementById(id);
const DOWNLOAD_ONLY = ['directory', 'saveAs', 'autoDownload'];

init();

async function init() {
  const settings = await getSettings();
  for (const [key, value] of Object.entries(settings)) {
    const fields = form.querySelectorAll(`[name="${key}"]`);
    for (const field of fields) {
      if (field.type === 'radio') field.checked = field.value === value;
      else if (field.type === 'checkbox') field.checked = !!value;
      else field.value = value;
    }
  }
  updatePreview();
  await updatePermission();
  await showShortcut();
}

form.addEventListener('change', async (e) => {
  const field = e.target;
  if (!field.name) return;
  let value = field.type === 'checkbox' ? field.checked : field.value;
  if (field.type === 'number') {
    const n = Math.round(Number(value));
    value = Number.isFinite(n) && n > 0 ? Math.min(Number(field.max), Math.max(Number(field.min), n)) : DEFAULTS[field.name];
    field.value = value;
  }
  if (field.name === 'filename' && !value.trim()) {
    value = DEFAULTS.filename;
    field.value = value;
  }
  // Turning on a setting that needs chrome.downloads asks for it first. The
  // request must be the first await so it still counts as a user gesture; it
  // returns true at once when the permission is already granted.
  if (DOWNLOAD_ONLY.includes(field.name) && value) {
    const granted = await chrome.permissions.request({ permissions: ['downloads'] });
    await updatePermission();
    if (!granted) {
      if (field.type === 'checkbox') field.checked = false;
      toast('That setting needs the Downloads permission.');
      return;
    }
  }
  await setSettings({ [field.name]: value });
  toast('Saved');
});

$('filename').addEventListener('input', updatePreview);

let hasDownloads = false;

$('perm-toggle').addEventListener('click', async () => {
  if (hasDownloads) {
    await chrome.permissions.remove({ permissions: ['downloads'] });
    await setSettings({ saveAs: false, autoDownload: false });
    form.querySelector('[name=saveAs]').checked = false;
    form.querySelector('[name=autoDownload]').checked = false;
  } else {
    await chrome.permissions.request({ permissions: ['downloads'] });
  }
  await updatePermission();
});

$('edit-shortcut').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

function updatePreview() {
  const sample = { url: 'https://example.com/blog/post?id=7', title: 'A blog post', createdAt: Date.now() };
  $('filename-preview').textContent = formatFilename($('filename').value, sample, 'png');
}

async function updatePermission() {
  const has = (hasDownloads = await hasDownloadsPermission());
  $('perm-status').textContent = has
    ? 'Seize the Page can save into a folder, show Save As, and download automatically.'
    : 'Files are saved to your Downloads folder by the browser. To pick a folder, always show Save As, or download automatically, allow Seize the Page to manage downloads.';
  $('perm-toggle').textContent = has ? 'Remove permission' : 'Allow';
  for (const row of document.querySelectorAll('.needs-downloads')) row.classList.toggle('disabled', !has);
}

async function showShortcut() {
  const commands = await chrome.commands.getAll();
  const action = commands.find((c) => c.name === '_execute_action');
  $('shortcut').textContent = action?.shortcut || 'Not set';
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
}
