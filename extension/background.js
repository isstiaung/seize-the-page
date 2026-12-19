import { saveCapture } from './db.js';
import { pagePrepare, pageStep, pageRestore } from './page.js';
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

chrome.action.onClicked.addListener(async (tab) => {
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
  try {
    const record = await captureTab(tab);
    // A capture that was cut short still opens its tab, so the reason shows.
    if ((await autoDownload(record)) && !record.truncated) {
      await flashBadge(tab.id, '✓', '#15803d');
      return;
    }
    await openResult(tab, `id=${encodeURIComponent(record.id)}`);
  } catch (err) {
    console.error('Seize the Page capture failed', err);
    const msg = String(err?.message || err);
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
});

// The page keeps a port open while a capture is running; if this worker stops,
// the port closes and the page restores itself.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'seize-the-page-capture') port.disconnect();
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'library', title: 'All screenshots', contexts: ['action'] });
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'library') chrome.tabs.create({ url: chrome.runtime.getURL('files.html') });
});

async function captureTab(tab) {
  const tabId = tab.id;
  if (running.has(tabId)) throw new Error('BUSY');
  const control = { stop: false, startedAt: Date.now() };
  running.set(tabId, control);
  try {
    return await runCapture(tab, control);
  } finally {
    running.delete(tabId);
    finishedAt.set(tabId, Date.now());
    chrome.action.setTitle({ tabId, title: DEFAULT_TITLE }).catch(() => {});
  }
}

async function runCapture(tab, control) {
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
  await chrome.action.setBadgeText({ tabId, text: '0%' });
  await chrome.action.setTitle({ tabId, title: 'Capturing… click again to stop and keep what is captured so far' });

  let info;
  try {
    info = await exec(pagePrepare, [token]);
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
      // The window was resized (or an infobar or DevTools appeared): frames
      // would no longer line up.
      if (Math.abs(step.viewportWidth - info.viewportWidth) > 1 || Math.abs(step.viewportHeight - info.viewportHeight) > 1) {
        throw new Error('RESIZED');
      }

      const dataUrl = await captureVisible(tabId);
      const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());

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
      const sh = Math.min(Math.round(crop.height * scale), bitmap.height - sy);
      let destY = Math.round(step.offset * scale);
      // Close one- or two-pixel gaps left by rounding.
      if (destY > drawnBottom && destY - drawnBottom <= 3) destY = drawnBottom;
      // Draw only rows not drawn yet: an overlapping frame must not cover the
      // previous one (it may hold fixed headers that are now hidden).
      const from = Math.max(destY, drawnBottom);
      // "N more screens": the image ends exactly N screens past where the page
      // originally ended, even if this frame reaches further.
      const limitBottom = info.total + maxScreens * crop.height;
      const hitLimit = step.offset + crop.height >= limitBottom - 0.5;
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
      frames++;
      const pct = Math.min(99, Math.round(((step.offset + crop.height) / Math.max(step.total, 1)) * 100));
      await chrome.action.setBadgeText({ tabId, text: `${pct}%` });

      if (step.done) break;
      extraScreens = Math.max(0, (step.offset + crop.height - info.total) / crop.height);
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
    return record;
  } finally {
    await exec(pageRestore, [token]).catch(() => {});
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
