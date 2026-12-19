import { saveCapture, pruneCaptures } from './db.js';
import { pagePrepare, pageScrollTo, pageRestore } from './page.js';

// Chrome allows captureVisibleTab at most twice a second.
const MIN_CAPTURE_GAP_MS = 550;
// Very tall pages are split into several images: a single canvas tops out
// around 32k px a side, and smaller pieces keep memory use reasonable.
const MAX_PART_PIXELS = 64_000_000;
const MAX_PART_HEIGHT = 32_000;
// Stop endless-scroll pages from capturing forever.
const MAX_FRAMES = 250;

const busyTabs = new Set();

chrome.action.onClicked.addListener(async (tab) => {
  if (busyTabs.has(tab.id)) return;
  busyTabs.add(tab.id);
  try {
    const id = await captureTab(tab);
    await openResult(tab, `id=${id}`);
  } catch (err) {
    console.error('Tallshot capture failed', err);
    await openResult(tab, `error=${encodeURIComponent(explain(err, tab))}`);
  } finally {
    busyTabs.delete(tab.id);
    await chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {});
  }
});

async function captureTab(tab) {
  const tabId = tab.id;
  const exec = async (func, args = []) => {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return res?.result;
  };

  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#1d4ed8' });
  await chrome.action.setBadgeText({ tabId, text: '0%' });

  const info = await exec(pagePrepare);
  try {
    const { crop, total, viewportWidth } = info;
    const step = Math.max(1, crop.height);
    const positions = [];
    for (let y = 0; y < total && positions.length < MAX_FRAMES; y += step) positions.push(y);
    const truncated = positions.length * step < total;
    const cssHeight = Math.min(total, positions.length * step);

    let scale, width, height, parts, done = [];
    let lastCapture = 0;

    for (let i = 0; i < positions.length; i++) {
      const actualY = await exec(pageScrollTo, [positions[i], i > 0]);

      const wait = lastCapture + MIN_CAPTURE_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      const current = await chrome.tabs.get(tabId);
      if (!current.active) throw new Error('TAB_SWITCHED');
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastCapture = Date.now();
      const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());

      if (!parts) {
        scale = bitmap.width / viewportWidth;
        width = Math.round(crop.width * scale);
        height = Math.round(cssHeight * scale);
        const partHeight = Math.min(MAX_PART_HEIGHT, Math.floor(MAX_PART_PIXELS / width));
        parts = [];
        for (let top = 0; top < height; top += partHeight) {
          parts.push({ top, height: Math.min(partHeight, height - top), canvas: null });
        }
      }

      // Scroll positions only ever increase, so any piece that ends above
      // this frame is finished: encode it now and free its canvas.
      const destY = Math.round(actualY * scale);
      while (parts.length > done.length && parts[done.length].top + parts[done.length].height <= destY) {
        done.push(await finishPart(parts[done.length]));
      }

      const sx = Math.round(crop.x * scale);
      const sy = Math.round(crop.y * scale);
      const sh = Math.min(Math.round(crop.height * scale), bitmap.height - sy);
      for (const part of parts) {
        if (destY + sh <= part.top || destY >= part.top + part.height) continue;
        if (!part.canvas) part.canvas = new OffscreenCanvas(width, part.height);
        part.canvas.getContext('2d').drawImage(bitmap, sx, sy, width, sh, 0, destY - part.top, width, sh);
      }
      bitmap.close();

      const pct = Math.round(((i + 1) / positions.length) * 100);
      await chrome.action.setBadgeText({ tabId, text: `${pct}%` });
    }

    while (done.length < parts.length) done.push(await finishPart(parts[done.length]));

    const id = crypto.randomUUID();
    await saveCapture({
      id,
      createdAt: Date.now(),
      url: info.url,
      title: info.title,
      width,
      height,
      scale,
      truncated,
      parts: done,
    });
    await pruneCaptures();
    return id;
  } finally {
    await exec(pageRestore).catch(() => {});
  }
}

async function finishPart(part) {
  const canvas = part.canvas || new OffscreenCanvas(1, 1);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  part.canvas = null;
  return blob;
}

async function openResult(tab, query) {
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`capture.html?${query}`),
    index: tab.index + 1,
    openerTabId: tab.id,
  });
}

function explain(err, tab) {
  const msg = String(err?.message || err);
  const url = tab.url || '';
  if (msg === 'TAB_SWITCHED') return 'You switched tabs mid-capture. Stay on the page until the badge reaches 100%.';
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/.test(url) || /chromewebstore\.google\.com|chrome\.google\.com\/webstore/.test(url)) {
    return 'Chrome does not let extensions capture its own pages (settings, new tab, the Web Store). Try a regular web page.';
  }
  if (url.startsWith('file:')) {
    return 'To capture local files, open chrome://extensions, click Details on Tallshot, and turn on "Allow access to file URLs".';
  }
  if (/Cannot access|permission/i.test(msg)) return `Chrome blocked access to this page: ${msg}`;
  return `Something went wrong: ${msg}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
