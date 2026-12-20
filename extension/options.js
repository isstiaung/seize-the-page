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
  await updatePhone();
  await showShortcut();
  // Sent here from "Capture at phone width" before the permission was given.
  if (location.hash === '#phone' && !(await hasPhonePermission())) {
    $('phone').classList.add('attention');
    $('phone').scrollIntoView({ block: 'center' });
  }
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

const hasPhonePermission = () => chrome.permissions.contains({ permissions: ['debugger'] });

$('phone-toggle').addEventListener('click', async () => {
  if (await hasPhonePermission()) await chrome.permissions.remove({ permissions: ['debugger'] });
  else if (await chrome.permissions.request({ permissions: ['debugger'] })) toast('Phone-width captures are on. Right-click the toolbar button to use them.');
  $('phone').classList.remove('attention');
  await updatePhone();
});

async function updatePhone() {
  const has = await hasPhonePermission();
  $('phone-status').textContent = has
    ? 'On. "Capture at phone width" lays the page out as a 393-pixel-wide phone screen. While it runs, Chrome shows a "started debugging this browser" bar; that is Chrome\'s phone emulator at work, and it goes away when the capture ends.'
    : '"Capture at phone width" lays the page out as a phone screen, using Chrome\'s built-in phone emulator. Chrome lists that as "debugger" access, and its prompt says the extension can "read and change all your data on all websites". Seize the Page uses it only during a phone-width capture, and nothing leaves your browser. You can turn it off here at any time.';
  $('phone-toggle').textContent = has ? 'Turn off' : 'Allow';
}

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
  const names = { _execute_action: 'Capture the whole page', 'capture-element': 'Capture an element', 'capture-delayed': 'Capture after a countdown', 'capture-phone': 'Capture at phone width' };
  const list = $('shortcuts');
  list.replaceChildren();
  for (const [name, label] of Object.entries(names)) {
    const c = commands.find((x) => x.name === name);
    const row = document.createElement('div');
    const key = document.createElement('span');
    key.className = 'kbd';
    key.textContent = c?.shortcut || 'Not set';
    row.append(key, ` ${label}`);
    list.append(row);
  }
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
}
