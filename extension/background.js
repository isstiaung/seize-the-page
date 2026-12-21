import { saveCapture, saveEdits } from './db.js';
import { pagePrepare, pageStep, pageRestore, pagePick, pageCancelPick } from './page.js';
import { getSettings } from './settings.js';
import { exportImages, makeThumbnail, context2d } from './export.js';
import { saveFiles, hasDownloadsPermission } from './save.js';

// Chrome allows captureVisibleTab at most twice a second, across all tabs.
const MIN_CAPTURE_GAP_MS = 550;
// Very tall pages are split into several images: a canvas tops out around
// 32k px a side, and smaller pieces keep memory use reasonable.
const MAX_PART_PIXELS = 64_000_000;
const MAX_PART_HEIGHT = 32_000;
// Infinite scroll: the "load at most N more screens" option counts only
// screens past the page's original bottom, kept within these bounds. Ordinary
// long pages are captured in full, up to a hard cap for safety.
const MORE_SCREENS_MIN = 1;
const MORE_SCREENS_MAX = 500;
const HARD_MAX_FRAMES = 1000;
const MAX_LINKS = 5000;
const EXTENSION_ORIGIN = chrome.runtime.getURL('');
// Phone-width captures: an iPhone 15-sized screen. Not "mobile": that mode
// lays pages without a mobile viewport out at 980px and zooms them to fit.
const PHONE = { width: 393, height: 852, deviceScaleFactor: 3, mobile: false };
// How long the element picker waits for a click.
const PICK_TIMEOUT_MS = 120_000;
// Errors that mean "you cancelled": no error tab for these.
const QUIET = new Set(['CANCELLED', 'PICK_CANCELLED']);

// Captures in progress, by tab id. A second press on the same tab stops the
// capture and keeps what has been captured so far.
const running = new Map();
// When each tab's last capture finished, to ignore a press that was meant to
// stop a capture but arrived just after it ended.
const finishedAt = new Map();
const PRESS_GRACE_MS = 1000;
// A page step that takes this long means the page is stuck (an alert, a hang).
const STEP_TIMEOUT_MS = 30_000;
const DEFAULT_TITLE = chrome.runtime.getManifest().action.default_title;

chrome.action.onClicked.addListener((tab) => startCapture(tab));

// opts: { element, delay, phone } (see runCapture).
async function startCapture(tab, opts = {}) {
  const current = running.get(tab.id);
  if (current) {
    // Ignore a press right after starting (a double click, a repeating key).
    if (Date.now() - current.startedAt < PRESS_GRACE_MS) return;
    current.stop = true;
    chrome.action.setTitle({ tabId: tab.id, title: 'Stopping…' }).catch(() => {});
    return;
  }
  // Nothing to capture on Seize the Page's own pages.
  if (tab.url?.startsWith(EXTENSION_ORIGIN)) return;
  if (Date.now() - (finishedAt.get(tab.id) || 0) < PRESS_GRACE_MS) return;
  if (opts.phone && !(await chrome.permissions.contains({ permissions: ['debugger'] }))) {
    // Only the options page can ask for a permission.
    await chrome.tabs.create({ url: chrome.runtime.getURL('options.html#phone'), index: tab.index + 1, openerTabId: tab.id });
    return;
  }
  try {
    const record = await captureTab(tab, opts);
    // A capture that was cut short still opens its tab, so the reason shows.
    if ((await autoDownload(record)) && !record.truncated) {
      await flashBadge(tab.id, '✓', '#15803d');
      return;
    }
    await openResult(tab, `id=${encodeURIComponent(record.id)}`);
  } catch (err) {
    const msg = String(err?.message || err);
    if (QUIET.has(msg)) return;
    console.error('Seize the Page capture failed', err);
    const now = await chrome.tabs.get(tab.id).catch(() => null);
    if (!now) return; // the tab was closed mid-capture: nothing to show
    const { code, text } = explain(msg, tab);
    // Don't steal focus from a tab the user has moved on to.
    const stillActive = now.active;
    await openResult(tab, `error=${encodeURIComponent(text)}&code=${code}`, stillActive).catch(() => {});
  } finally {
    if (!(await chrome.action.getBadgeText({ tabId: tab.id }).catch(() => '')).startsWith('✓')) {
      await chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {});
    }
  }
}

// The page keeps a port open while a capture is running; if this worker stops,
// the port closes and the page restores itself.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'seize-the-page-capture') port.disconnect();
});

// Edits from result tabs, saved one at a time in the order they were made.
let editQueue = Promise.resolve();
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg?.type !== 'save-edits' || sender.id !== chrome.runtime.id) return;
  editQueue = editQueue
    .then(() => saveEdits(msg.id, msg.edits, msg.from))
    .then(() => respond({}), (err) => respond({ error: String(err?.message || err) }));
  return true;
});

// Other ways to capture, from the toolbar button's menu, the page's
// right-click menu, and keyboard shortcuts (set at chrome://extensions/shortcuts).
const delayTitle = (n) => `Capture in ${n} second${n === 1 ? '' : 's'}`;

async function buildMenus() {
  const { delaySeconds } = await getSettings();
  await chrome.contextMenus.removeAll();
  const add = (props) => chrome.contextMenus.create(props, () => void chrome.runtime.lastError);
  add({ id: 'element', title: 'Capture an element…', contexts: ['action'] });
  add({ id: 'delay', title: delayTitle(delaySeconds), contexts: ['action'] });
  add({ id: 'phone', title: 'Capture at phone width', contexts: ['action'] });
  add({ id: 'library', title: 'All screenshots', contexts: ['action'] });
  const page = ['page', 'frame', 'link', 'image', 'selection', 'video'];
  add({ id: 'page', title: 'Seize the Page', contexts: page });
  add({ id: 'page-full', parentId: 'page', title: 'Capture the whole page', contexts: page });
  add({ id: 'page-element', parentId: 'page', title: 'Capture an element…', contexts: page });
  add({ id: 'page-delay', parentId: 'page', title: delayTitle(delaySeconds), contexts: page });
  add({ id: 'page-phone', parentId: 'page', title: 'Capture at phone width', contexts: page });
}
chrome.runtime.onInstalled.addListener(buildMenus);
chrome.runtime.onStartup.addListener(buildMenus);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync' || !changes.delaySeconds) return;
  const title = delayTitle((changes.delaySeconds.newValue ?? 3));
  for (const id of ['delay', 'page-delay']) chrome.contextMenus.update(id, { title }, () => void chrome.runtime.lastError);
});

const MODES = {
  full: {},
  element: { element: true },
  delay: { delay: true },
  phone: { phone: true },
};

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'library') return chrome.tabs.create({ url: chrome.runtime.getURL('files.html') });
  const mode = String(info.menuItemId).replace(/^page-/, '');
  if (tab && MODES[mode]) startCapture(tab, MODES[mode]);
});

chrome.commands.onCommand.addListener((command, tab) => {
  const mode = { 'capture-element': 'element', 'capture-delayed': 'delay', 'capture-phone': 'phone' }[command];
  if (tab && mode) startCapture(tab, MODES[mode]);
});

async function captureTab(tab, opts = {}) {
  const tabId = tab.id;
  if (running.has(tabId)) throw new Error('BUSY');
  const control = { stop: false, startedAt: Date.now() };
  running.set(tabId, control);
  try {
    if (!opts.phone) return await runCapture(tab, control, opts);
    return await withPhone(tabId, (shoot) => runCapture(tab, control, opts, shoot));
  } finally {
    running.delete(tabId);
    finishedAt.set(tabId, Date.now());
    chrome.action.setTitle({ tabId, title: DEFAULT_TITLE }).catch(() => {});
  }
}

// opts.element: let the user pick part of the page, and capture just that.
// opts.delay: count down first (settings.delaySeconds), to open a menu.
// shoot: takes one screenshot of the viewport (the phone mode brings its own).
async function runCapture(tab, control, opts = {}, shoot = () => captureVisible(tab.id)) {
  const tabId = tab.id;
  const token = crypto.randomUUID();
  const settings = await getSettings();
  const maxScreens = Math.min(MORE_SCREENS_MAX, Math.max(MORE_SCREENS_MIN, Math.round(Number(settings.maxScreens)) || 10));
  const exec = async (func, args = []) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('PAGE_HUNG')), STEP_TIMEOUT_MS);
    });
    try {
      const [res] = await Promise.race([chrome.scripting.executeScript({ target: { tabId }, func, args }), timeout]);
      return res?.result;
    } finally {
      clearTimeout(timer);
    }
  };

  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#1d4ed8' });

  if (opts.delay) {
    const seconds = Math.min(60, Math.max(1, Math.round(Number(settings.delaySeconds)) || 3));
    await chrome.action.setTitle({ tabId, title: 'Counting down… click again to cancel' });
    for (let n = seconds; n > 0; n--) {
      await chrome.action.setBadgeText({ tabId, text: String(n) });
      await sleep(1000);
      if (control.stop) throw new Error('CANCELLED');
    }
  }

  if (opts.element) {
    await chrome.action.setBadgeText({ tabId, text: 'pick' });
    await chrome.action.setTitle({ tabId, title: 'Click the part of the page to capture (Esc or click here to cancel)' });
    let picked;
    try {
      const pickRun = chrome.scripting.executeScript({ target: { tabId }, func: pagePick }).then(([r]) => !!r?.result);
      const deadline = Date.now() + PICK_TIMEOUT_MS;
      // Wait for the click, but give up on a second press or after a while.
      while (picked === undefined) {
        picked = await Promise.race([pickRun, sleep(300).then(() => undefined)]);
        if (picked === undefined && (control.stop || Date.now() > deadline)) {
          await chrome.scripting.executeScript({ target: { tabId }, func: pageCancelPick }).catch(() => {});
          picked = false;
        }
      }
    } catch (err) {
      return captureVisibleOnly(tab, err);
    }
    if (!picked) throw new Error('PICK_CANCELLED');
    control.stop = false;
  }

  await chrome.action.setBadgeText({ tabId, text: '0%' });
  await chrome.action.setTitle({ tabId, title: 'Capturing… click again to stop and keep what is captured so far' });

  let info;
  try {
    info = await exec(pagePrepare, [token, { element: !!opts.element, hideOverlays: !!settings.hideOverlays }]);
  } catch (err) {
    // Chrome's own pages can't be scripted; the visible area may still be capturable.
    return captureVisibleOnly(tab, err);
  }
  if (!info) throw new Error('PAGE_CHANGED');
  if (info.error) throw new Error(info.error);

  try {
    const { crop } = info;
    let scale, width, partHeight;
    const parts = [];
    const blobs = [];
    const partHeights = [];
    const links = [];
    let drawnBottom = 0; // device px written so far
    let frames = 0;
    let stopReason = null; // 'stopped' (pressed again), 'limit' (more-screens limit) or 'cap' (safety cap)
    // Screens of newly loaded content captured so far, past the page's original bottom.
    let extraScreens = 0;
    let thumb = null;
    let lastShot = null;
    let pickBox = null; // element captures: where the element is, CSS px

    const finishPart = async (part) => {
      let canvas = part.canvas;
      if (part.drawn < canvas.height) {
        // The last piece is usually shorter than the canvas: trim it.
        const trimmed = new OffscreenCanvas(width, Math.max(1, part.drawn));
        context2d(trimmed).drawImage(canvas, 0, 0);
        canvas = trimmed;
      }
      if (!thumb) thumb = await makeThumbnail(canvas, canvas.height);
      blobs.push(await canvas.convertToBlob({ type: 'image/png' }));
      partHeights.push(canvas.height);
      part.canvas = null;
    };

    for (;;) {
      if (control.stop && frames > 0) {
        stopReason = 'stopped';
        break;
      }
      const step = await exec(pageStep, [token, extraScreens < maxScreens]);
      if (!step || step.token !== token) throw new Error('PAGE_CHANGED');
      if (!Number.isFinite(step.offset)) break; // the page can't scroll any further
      // A narrower or wider window reflows the page: frames would no longer
      // line up. A change in height (an infobar or the downloads bar coming or
      // going) is fine: each frame reports the height it was taken at.
      if (Math.abs(step.viewportWidth - info.viewportWidth) > 1) throw new Error('RESIZED');
      const frameH = step.frameHeight ?? crop.height;

      let dataUrl = await shoot();
      // Exactly the previous screenshot, though the page has scrolled: on a
      // busy computer Chrome can return the old picture, even several times.
      // Take it again until it changes. A blank stretch can really be the
      // same, so that gets fewer tries.
      let bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
      if (dataUrl === lastShot) {
        for (let tries = isBlank(bitmap) ? 2 : 5; tries > 0 && dataUrl === lastShot; tries--) {
          await sleep(250);
          dataUrl = await shoot();
        }
        bitmap.close();
        bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
      }
      lastShot = dataUrl;

      if (!scale) {
        // devicePixelRatio is exact; the bitmap width is rounded. Prefer the
        // former unless the two disagree (some zoom levels).
        const byWidth = bitmap.width / info.viewportWidth;
        scale = Math.abs(byWidth - info.dpr) / info.dpr < 0.02 ? info.dpr : byWidth;
        width = Math.max(1, Math.min(Math.round(crop.width * scale), bitmap.width - Math.round(crop.x * scale)));
        partHeight = Math.max(1, Math.min(MAX_PART_HEIGHT, Math.floor(MAX_PART_PIXELS / width)));
      }

      const sx = Math.round(crop.x * scale);
      const sy = Math.round(crop.y * scale);
      const sh = Math.min(Math.round(frameH * scale), bitmap.height - sy);
      let destY = Math.round(step.offset * scale);
      // Close one- or two-pixel gaps left by rounding.
      if (destY > drawnBottom && destY - drawnBottom <= 3) destY = drawnBottom;
      // Draw only rows not drawn yet: an overlapping frame must not cover the
      // previous one (it may hold fixed headers that are now hidden).
      const from = Math.max(destY, drawnBottom);
      // "N more screens": the image ends exactly N screens past where the page
      // originally ended, even if this frame reaches further.
      const limitBottom = info.total + maxScreens * crop.height;
      const hitLimit = step.offset + frameH >= limitBottom - 0.5;
      const to = hitLimit ? Math.min(destY + sh, Math.round(limitBottom * scale)) : destY + sh;

      // Pieces entirely above this frame are finished: encode and free them.
      while (blobs.length < parts.length && parts[blobs.length].top + partHeight <= from) {
        await finishPart(parts[blobs.length]);
      }
      for (let y = from; y < to; ) {
        const index = Math.floor(y / partHeight);
        while (parts.length <= index) {
          parts.push({ top: parts.length * partHeight, canvas: new OffscreenCanvas(width, partHeight), drawn: 0 });
        }
        const part = parts[index];
        const end = Math.min(to, part.top + partHeight);
        context2d(part.canvas).drawImage(bitmap, sx, sy + (y - destY), width, end - y, 0, y - part.top, width, end - y);
        part.drawn = Math.max(part.drawn, end - part.top);
        y = end;
      }
      if (to > drawnBottom) drawnBottom = to;
      bitmap.close();

      if (links.length < MAX_LINKS) links.push(...step.links.slice(0, MAX_LINKS - links.length));
      if (step.pickBox) pickBox = step.pickBox;
      frames++;
      const pct = Math.min(99, Math.round(((step.offset + frameH) / Math.max(step.total, 1)) * 100));
      await chrome.action.setBadgeText({ tabId, text: `${pct}%` });

      if (step.done) break;
      extraScreens = Math.max(0, (step.offset + frameH - info.total) / crop.height);
      if (hitLimit) {
        stopReason = 'limit';
        break;
      }
      if (frames >= HARD_MAX_FRAMES) {
        stopReason = 'cap';
        break;
      }
    }
    if (!parts.length) throw new Error('NOTHING_CAPTURED');
    if (pickBox && (pickBox.x * scale >= width - 1 || (pickBox.x + pickBox.w) * scale <= 1)) throw new Error('PICK_OFFSCREEN');
    while (blobs.length < parts.length) await finishPart(parts[blobs.length]);

    const record = {
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      url: info.url,
      title: info.title,
      width,
      height: drawnBottom,
      scale,
      truncated: !!stopReason,
      stopReason,
      maxScreens,
      visibleOnly: false,
      parts: blobs,
      partHeights,
      thumb,
      links,
    };
    await saveCapture(record);
    // An element capture keeps the frames around the element and crops to it,
    // so the result shows just the element but can be widened in the editor.
    if (pickBox) {
      const x = Math.max(0, Math.round(pickBox.x * scale));
      const y = Math.max(0, Math.round(pickBox.y * scale));
      const crop = {
        x,
        y,
        w: Math.max(1, Math.min(width, Math.round((pickBox.x + pickBox.w) * scale)) - x),
        h: Math.max(1, Math.min(drawnBottom, Math.round((pickBox.y + pickBox.h) * scale)) - y),
      };
      if (crop.w < width || crop.h < drawnBottom) {
        record.edits = { crop, shapes: [] };
        await saveEdits(record.id, record.edits);
      }
    }
    return record;
  } finally {
    await exec(pageRestore, [token]).catch(() => {});
  }
}

// Whether a screenshot is one flat colour.
function isBlank(bitmap) {
  const ctx = context2d(new OffscreenCanvas(64, 64));
  ctx.drawImage(bitmap, 0, 0, 64, 64);
  const px = new Uint32Array(ctx.getImageData(0, 0, 64, 64).data.buffer);
  return px.every((v) => v === px[0]);
}

// Phone width: Chrome's own device emulation (the debugger API, which shows
// Chrome's "started debugging this browser" bar while it runs). Screenshots
// come from the emulated screen itself.
// If the worker died during a phone capture, its tab is still phone-sized: let
// go of it when the worker starts again. (Detaching fails harmlessly on tabs
// some other tool is attached to.)
const leftovers = (async () => {
  if (!chrome.debugger) return;
  for (const t of await chrome.debugger.getTargets()) {
    if (t.attached && t.tabId) await chrome.debugger.detach({ tabId: t.tabId }).catch(() => {});
  }
})().catch(() => {});

async function withPhone(tabId, run) {
  const target = { tabId };
  const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
  await leftovers;
  try {
    await chrome.debugger.attach(target, '1.3');
  } catch (err) {
    throw new Error(/already attached|another debugger/i.test(String(err?.message)) ? 'DEBUGGER_BUSY' : String(err?.message || err));
  }
  let detached = false;
  const onDetach = (source) => {
    if (source.tabId === tabId) detached = true;
  };
  chrome.debugger.onDetach.addListener(onDetach);
  try {
    await send('Emulation.setDeviceMetricsOverride', PHONE);
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await sleep(600); // let the page lay itself out for the narrow screen
    return await run(async () => {
      if (detached) throw new Error('DEBUGGER_GONE');
      if (!(await chrome.tabs.get(tabId)).active) throw new Error('TAB_SWITCHED');
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      return `data:image/png;base64,${data}`;
    });
  } finally {
    chrome.debugger.onDetach.removeListener(onDetach);
    if (!detached) {
      await send('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
      await chrome.debugger.detach(target).catch(() => {});
    }
    // Chrome's debugging bar closing resizes every tab in the window; let it
    // settle so a capture started straight after isn't thrown off.
    await waitForStableViewport(tabId);
  }
}

async function waitForStableViewport(tabId) {
  let last = '';
  for (let i = 0; i < 12; i++) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: () => `${innerWidth}x${innerHeight}` }).catch(() => []);
    const now = r?.result || '';
    if (now && now === last) return;
    last = now;
    await sleep(250);
  }
}

// Fallback for pages Chrome won't let extensions script, such as the new tab
// page: capture just what is on screen, if Chrome allows even that.
async function captureVisibleOnly(tab, originalError) {
  let dataUrl;
  try {
    // captureVisibleTab shoots whatever is showing: make sure it is still this tab.
    const current = await chrome.tabs.get(tab.id);
    if (!current.active) throw new Error('TAB_SWITCHED');
    dataUrl = await captureVisible(current.id);
  } catch {
    throw originalError;
  }
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  const record = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    url: tab.url || '',
    title: tab.title || '',
    width: bitmap.width,
    height: bitmap.height,
    scale: tab.width ? bitmap.width / tab.width : 1,
    truncated: false,
    visibleOnly: true,
    parts: [blob],
    partHeights: [bitmap.height],
    thumb: await makeThumbnail(bitmap, bitmap.height),
    links: [],
  };
  bitmap.close();
  await saveCapture(record);
  return record;
}

// One shared throttle for every capture, so two captures in different
// windows don't trip Chrome's quota. Retries a couple of times if it does
// trip, or if Chrome fails to read the frame back (an occasional GPU hiccup).
let nextSlot = 0;
async function captureVisible(tabId) {
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const slot = Math.max(now, nextSlot);
    nextSlot = slot + MIN_CAPTURE_GAP_MS;
    if (slot > now) await sleep(slot - now);
    // captureVisibleTab shoots whatever is showing in the window, so check
    // right before it that this tab is still the one showing.
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) throw new Error('TAB_SWITCHED');
    try {
      return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    } catch (err) {
      if (attempt < 2 && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|readback failed/i.test(String(err?.message))) {
        await sleep(1000);
        continue;
      }
      throw err;
    }
  }
}

async function autoDownload(record) {
  const settings = await getSettings();
  if (!settings.autoDownload || !(await hasDownloadsPermission())) return false;
  try {
    await saveFiles(await exportImages(record, settings), settings, { saveAs: false });
    return true;
  } catch (err) {
    console.error('Seize the Page auto-download failed; opening the result tab instead', err);
    return false;
  }
}

async function openResult(tab, query, active = true) {
  const url = chrome.runtime.getURL(`capture.html?${query}`);
  try {
    await chrome.tabs.create({ url, windowId: tab.windowId, index: tab.index + 1, openerTabId: tab.id, active });
  } catch {
    // The source tab moved or closed; open it anywhere.
    await chrome.tabs.create({ url, active });
  }
}

async function flashBadge(tabId, text, color) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {}), 2500);
}

function explain(msg, tab) {
  const url = tab.url || '';
  if (msg === 'TAB_SWITCHED') {
    return { code: 'switched', text: 'You switched tabs mid-capture. Stay on the page until the badge reaches 100%.' };
  }
  if (msg === 'PAGE_CHANGED') {
    return { code: 'changed', text: 'The page navigated or reloaded during the capture. Try again once it has finished loading.' };
  }
  if (msg === 'RESIZED') {
    return { code: 'resized', text: 'The window changed size during the capture. Keep the window as it is until the badge reaches 100%.' };
  }
  if (msg === 'PAGE_HUNG') {
    return { code: 'hung', text: 'The page stopped responding during the capture (an alert or dialog may be open). Close it and try again.' };
  }
  if (msg === 'PICK_GONE') {
    return { code: 'changed', text: 'The part you picked disappeared from the page before it could be captured. Try again.' };
  }
  if (msg === 'PICK_OFFSCREEN') {
    return { code: 'offscreen', text: 'The part you picked sits outside the visible page. Scroll it into view, then try again.' };
  }
  if (msg === 'DEBUGGER_BUSY') {
    return { code: 'debugger', text: 'Close DevTools on this page, then capture at phone width again. Chrome lets only one tool emulate a phone at a time.' };
  }
  if (msg === 'DEBUGGER_GONE') {
    return { code: 'debugger', text: 'The phone-width capture was cancelled from Chrome\'s "started debugging" bar.' };
  }
  if (msg === 'PINCH_ZOOM') {
    return { code: 'pinch', text: 'The page is pinch-zoomed. Zoom back out with a pinch or trackpad gesture, then try again.' };
  }
  if (url.startsWith('file:')) {
    return { code: 'file', text: 'To capture files on your computer, allow Seize the Page to access file URLs, then try again.' };
  }
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/.test(url) || /chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(url) || /cannot be scripted|Cannot access/i.test(msg)) {
    return { code: 'restricted', text: 'Chrome does not let extensions capture this page (browser pages, the new tab page and the Web Store). Try a regular web page.' };
  }
  return { code: 'other', text: `Something went wrong: ${msg}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
