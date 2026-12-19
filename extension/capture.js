import { getCapture, deleteCapture } from './db.js';
import { buildPdf } from './pdf.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// PDF pages can be at most 14400pt tall; at 0.75pt per CSS px that is 19200px.
const PDF_MAX_CSS_HEIGHT = 19200;

let capture;

init();

async function init() {
  const error = params.get('error');
  if (error) return showError(error);

  capture = await getCapture(params.get('id')).catch(() => null);
  if (!capture) return showError('This capture is gone. Tallshot keeps your 15 most recent screenshots.');

  const host = hostOf(capture.url);
  document.title = `Screenshot · ${capture.title || host}`;
  $('title').textContent = capture.title || host;
  const sub = $('subtitle');
  const link = document.createElement('a');
  link.href = capture.url;
  link.textContent = host;
  link.target = '_blank';
  link.rel = 'noreferrer';
  sub.append(link, ` · ${capture.width} × ${capture.height} px · ${new Date(capture.createdAt).toLocaleString()}`);

  const notes = [];
  if (capture.parts.length > 1) notes.push(`This page is very tall, so it was saved as ${capture.parts.length} images stacked top to bottom. Each download includes all of them.`);
  if (capture.truncated) notes.push('The page kept growing as it scrolled (infinite scroll), so the capture stops partway down.');
  if (notes.length) {
    $('notice').textContent = notes.join(' ');
    $('notice').hidden = false;
  }

  for (const blob of capture.parts) {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    img.alt = capture.parts.length > 1 ? 'Part of the page screenshot' : 'Full page screenshot';
    img.addEventListener('click', toggleZoom);
    $('stage').append(img);
  }
  $('actions').hidden = false;
}

const actions = {
  async png() {
    capture.parts.forEach((blob, i) => download(blob, fileName('png', i)));
  },
  async jpg() {
    for (let i = 0; i < capture.parts.length; i++) {
      download(await toJpeg(capture.parts[i]), fileName('jpg', i));
    }
  },
  async pdf() {
    const pages = [];
    const sliceHeight = Math.floor(PDF_MAX_CSS_HEIGHT * capture.scale);
    for (const blob of capture.parts) {
      const bitmap = await createImageBitmap(blob);
      for (let top = 0; top < bitmap.height; top += sliceHeight) {
        const h = Math.min(sliceHeight, bitmap.height - top);
        const jpeg = new Uint8Array(await (await toJpeg(bitmap, top, h)).arrayBuffer());
        pages.push({
          jpeg,
          pxWidth: bitmap.width,
          pxHeight: h,
          ptWidth: (bitmap.width / capture.scale) * 0.75,
          ptHeight: (h / capture.scale) * 0.75,
        });
      }
      bitmap.close();
    }
    download(buildPdf(pages), fileName('pdf'));
  },
  async copy() {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': capture.parts[0] })]);
    toast(capture.parts.length > 1 ? 'Copied the first part. Use Download to get all of it.' : 'Copied to clipboard');
  },
  zoom: toggleZoom,
  async delete() {
    await deleteCapture(capture.id);
    window.close();
  },
};

$('actions').addEventListener('click', async (e) => {
  const button = e.target.closest('button[data-action]');
  if (!button) return;
  button.disabled = true;
  try {
    await actions[button.dataset.action]();
  } catch (err) {
    console.error(err);
    toast(`Couldn't ${button.textContent.toLowerCase()}: ${err.message}`);
  } finally {
    button.disabled = false;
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

async function toJpeg(source, top = 0, height) {
  const bitmap = source instanceof Blob ? await createImageBitmap(source) : source;
  const h = height ?? bitmap.height;
  const canvas = new OffscreenCanvas(bitmap.width, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, h);
  ctx.drawImage(bitmap, 0, top, bitmap.width, h, 0, 0, bitmap.width, h);
  if (source instanceof Blob) bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function fileName(ext, partIndex) {
  const d = new Date(capture.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const part = partIndex !== undefined && capture.parts.length > 1 ? `-part${partIndex + 1}` : '';
  return `screenshot-${hostOf(capture.url).replace(/[^a-z0-9.-]/gi, '_')}-${stamp}${part}.${ext}`;
}

function hostOf(url) {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function showError(message) {
  document.title = 'Capture failed';
  $('title').textContent = 'Capture failed';
  $('notice').textContent = message;
  $('notice').classList.add('error');
  $('notice').hidden = false;
}

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}
