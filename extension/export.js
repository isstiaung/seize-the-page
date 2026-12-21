// Turns a stored capture into files: PNG/JPG images, a PDF, or a clipboard
// image. Uses only OffscreenCanvas, so it runs both on extension pages and in
// the service worker (for auto-download).
import { buildPdf } from './pdf.js';
import { paperSize, formatFilename, formatDate } from './settings.js';
import { hasEdits, outputRect, drawShapes } from './edits.js';

// PDF pages can be at most 14400pt on a side.
const PDF_MAX_PT = 14400;
const CSS_PX_TO_PT = 0.75;
// Google Docs and Slides reject pasted images above roughly 25 megapixels.
const COPY_MAX_PIXELS = 25_000_000;
const CANVAS_MAX_SIDE = 32_000;

// Every canvas Seize the Page draws on is kept in ordinary memory rather than on the
// graphics card. The images are huge (up to 64 megapixels), and building them
// on the GPU was linked to browser GPU-process crashes. The option only takes
// effect on a canvas's first getContext call, so always go through this.
export function context2d(canvas) {
  return canvas.getContext('2d', { willReadFrequently: true });
}

export async function exportImages(capture, settings, format = settings.format) {
  if (!hasEdits(capture.edits)) {
    const count = capture.parts.length;
    const files = [];
    for (let i = 0; i < count; i++) {
      const blob = format === 'jpg' ? await toJpeg(capture.parts[i]) : capture.parts[i];
      files.push({ blob, name: formatFilename(settings.filename, capture, format, i, count) });
    }
    return files;
  }
  // Edited: draw the cropped, annotated image afresh, split into parts the
  // same way captures are.
  const src = new Source(capture);
  await src.init();
  const partH = Math.max(1, Math.min(CANVAS_MAX_SIDE, Math.floor(64e6 / src.width)));
  const count = Math.ceil(src.height / partH);
  const files = [];
  for (let i = 0; i < count; i++) {
    const top = i * partH;
    const h = Math.min(partH, src.height - top);
    const canvas = new OffscreenCanvas(src.width, h);
    const ctx = context2d(canvas);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, src.width, h);
    await src.draw(ctx, top, h, 1);
    const blob = await canvas.convertToBlob(format === 'jpg' ? { type: 'image/jpeg', quality: 0.92 } : { type: 'image/png' });
    files.push({ blob, name: formatFilename(settings.filename, capture, format, i, count) });
  }
  src.close();
  return files;
}

export async function exportPdf(capture, settings) {
  const reader = new Source(capture);
  await reader.init();
  const W = reader.width;
  const H = reader.height;
  const crop = outputRect(capture);
  const s = capture.scale;
  const paper = paperSize(settings.paper);
  const stampH = settings.pdfStamp ? 20 : 0;

  // pxPerPt: how many image pixels fit in one PDF point.
  let pageW, pxPerPt, slicePx;
  if (paper) {
    pageW = paper[0];
    pxPerPt = W / pageW;
    slicePx = Math.floor((paper[1] - stampH) * pxPerPt);
  } else {
    pageW = (W / s) * CSS_PX_TO_PT;
    pxPerPt = s / CSS_PX_TO_PT;
    slicePx = Math.floor((PDF_MAX_PT - stampH) * pxPerPt);
  }
  slicePx = Math.min(slicePx, CANVAS_MAX_SIDE);

  const stamp = settings.pdfStamp ? stampText(capture, pageW) : null;
  // A link under a blur would give away what the blur hides.
  const blurs = (capture.edits?.shapes || []).filter((b) => b.type === 'blur');
  const blurred = (l) => blurs.some((b) => l.x * s < b.x + b.w && (l.x + l.w) * s > b.x && l.y * s < b.y + b.h && (l.y + l.h) * s > b.y);
  const links = settings.pdfLinks ? (capture.links || []).filter((l) => !blurred(l)) : [];
  const pages = [];

  const smart = !!paper && settings.smartBreaks !== false;
  const pageHeights = [];
  for (let top = 0; top < H; ) {
    let h = Math.min(slicePx, H - top);
    let canvas = new OffscreenCanvas(W, h);
    const ctx = context2d(canvas);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, h);
    await reader.draw(ctx, top, h, 1);
    // Smart page breaks: end the page in a gap between lines rather than
    // through the middle of one. The rest moves to the next page.
    if (smart && top + h < H) {
      const cut = quietRow(ctx, W, h);
      if (cut) {
        const shorter = new OffscreenCanvas(W, cut);
        context2d(shorter).drawImage(canvas, 0, 0);
        canvas = shorter;
        h = cut;
      }
    }
    pageHeights.push(h);
    const jpeg = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());

    const imgH = h / pxPerPt;
    const pageH = paper ? paper[1] : imgH + stampH;
    const page = {
      width: pageW,
      height: pageH,
      image: { jpeg, pxWidth: W, pxHeight: h, x: 0, y: pageH - stampH - imgH, w: pageW, h: imgH },
      texts: stamp ? [{ x: 10, y: pageH - 13.5, size: 7.5, str: stamp }] : [],
      links: [],
    };
    for (const link of links) {
      // Link boxes are in CSS px of the page; move them into the crop.
      const y0 = Math.max(link.y * s - crop.y, top);
      const y1 = Math.min((link.y + link.h) * s - crop.y, top + h);
      if (y1 - y0 < 1) continue;
      const lx0 = Math.max(0, link.x * s - crop.x);
      const lx1 = Math.min(W, (link.x + link.w) * s - crop.x);
      if (lx1 - lx0 < 1) continue;
      const x1 = lx0 / pxPerPt;
      const x2 = lx1 / pxPerPt;
      const yTop = pageH - stampH - (y0 - top) / pxPerPt;
      const yBottom = pageH - stampH - (y1 - top) / pxPerPt;
      page.links.push({ rect: [x1, yBottom, x2, yTop], uri: link.href });
    }
    pages.push(page);
    top += h;
  }
  reader.close();

  return { blob: buildPdf(pages), name: formatFilename(settings.filename, capture, 'pdf'), pageHeights };
}

// The best row to end a page at, in the bottom 30% of the band: the one that
// crosses the fewest changes of colour (a blank gap between lines,
// paragraphs or pictures), the lowest one if several tie. null if every row
// is busy (a photo), so the page keeps its full height.
function quietRow(ctx, w, h) {
  const from = Math.floor(h * 0.7);
  const rows = h - from;
  if (rows < 2) return null;
  const { data } = ctx.getImageData(0, from, w, rows);
  const step = Math.max(1, Math.floor(w / 400));
  const samples = Math.ceil(w / step);
  let best = null;
  let bestScore = Infinity;
  for (let r = rows - 1; r >= 1; r--) {
    const o = r * w * 4;
    const r0 = data[o], g0 = data[o + 1], b0 = data[o + 2];
    let busy = 0;
    for (let x = 0; x < w; x += step) {
      const i = o + x * 4;
      if (Math.abs(data[i] - r0) + Math.abs(data[i + 1] - g0) + Math.abs(data[i + 2] - b0) > 36) busy++;
    }
    if (busy < bestScore) {
      bestScore = busy;
      best = r;
      if (busy === 0) break;
    }
  }
  return bestScore <= samples * 0.02 ? from + best : null;
}

// The image to put on the clipboard. With fit on, every part is joined into
// one image and shrunk to at most 25 megapixels; otherwise only the first part
// is copied when there are several.
export async function exportClipboard(capture, fit) {
  const edited = hasEdits(capture.edits);
  const { w: W, h: H } = outputRect(capture);
  if (!fit && !edited) return { blob: capture.parts[0], partial: capture.parts.length > 1, scaled: false };
  if (!fit && edited) {
    // Unscaled: the first image of the edited result.
    const [first] = await exportImages(capture, { filename: '' }, 'png');
    return { blob: first.blob, partial: H > Math.min(CANVAS_MAX_SIDE, Math.floor(64e6 / W)), scaled: false };
  }
  const scale = Math.min(1, Math.sqrt(COPY_MAX_PIXELS / (W * H)), CANVAS_MAX_SIDE / H);
  if (scale === 1 && capture.parts.length === 1 && !edited) return { blob: capture.parts[0], partial: false, scaled: false };
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(W * scale)), Math.max(1, Math.round(H * scale)));
  const ctx = context2d(canvas);
  ctx.imageSmoothingQuality = 'high';
  const reader = new Source(capture);
  await reader.init();
  await reader.draw(ctx, 0, H, scale);
  reader.close();
  return { blob: await canvas.convertToBlob({ type: 'image/png' }), partial: false, scaled: scale < 1 };
}

// A small JPEG of the top of the page, for the screenshots library.
export async function makeThumbnail(source, sourceHeight) {
  const bitmap = source instanceof Blob ? await createImageBitmap(source) : source;
  const w = 480;
  const k = w / bitmap.width;
  const h = Math.max(1, Math.min(Math.round((sourceHeight ?? bitmap.height) * k), 360));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = context2d(canvas);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, bitmap.width, h / k, 0, 0, w, h);
  if (source instanceof Blob) bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

// The library's thumbnail for an edited capture: cropped and marked up like
// its exports, so it never shows what a blur or crop hides.
export async function makeEditedThumbnail(capture) {
  const src = new Source(capture);
  await src.init();
  try {
    const k = Math.min(2, 480 / src.width);
    const h = Math.min(src.height, 360 / k);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(src.width * k)), Math.max(1, Math.round(h * k)));
    const ctx = context2d(canvas);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    await src.draw(ctx, 0, h, k);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } finally {
    src.close();
  }
}

async function toJpeg(blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = context2d(canvas);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}

function stampText(capture, pageW) {
  const date = formatDate(new Date(capture.createdAt), "yyyy-MM-dd' 'HH:mm");
  // Helvetica averages about half an em per character.
  const maxChars = Math.floor((pageW - 20) / (7.5 * 0.5)) - date.length - 4;
  let url = capture.url || '';
  if (url.length > maxChars) url = `${url.slice(0, Math.max(0, maxChars - 1))}…`;
  return `${url}    ${date}`;
}

// The image an export shows: the capture, cropped, with its annotations.
// Draws any band of rows of it, moving down the image.
class Source {
  constructor(capture) {
    this.reader = new PartReader(capture);
    this.crop = outputRect(capture);
    this.shapes = capture.edits?.shapes || [];
    this.scale = capture.scale;
    this.width = this.crop.w;
    this.height = this.crop.h;
  }

  init() {
    return this.reader.init();
  }

  // Draws output rows [top, top + h) at (0, 0) of ctx, scaled by k.
  async draw(ctx, top, h, k) {
    ctx.save();
    ctx.translate(-this.crop.x * k, 0);
    await this.reader.draw(ctx, this.crop.y + top, h, k);
    ctx.restore();
    if (this.shapes.length) drawShapes(ctx, this.shapes, { ox: this.crop.x, oy: this.crop.y + top, k, scale: this.scale });
  }

  close() {
    this.reader.close();
  }
}

// Reads the stored image parts in order and draws any band of rows of the
// full screenshot, decoding each part only while it is needed.
class PartReader {
  constructor(capture) {
    this.blobs = capture.parts;
    this.heights = capture.partHeights;
    this.cache = new Map();
  }

  async init() {
    if (!this.heights) {
      this.heights = [];
      for (let i = 0; i < this.blobs.length; i++) this.heights.push((await this.get(i)).height);
    }
    this.tops = [];
    let y = 0;
    for (const h of this.heights) {
      this.tops.push(y);
      y += h;
    }
  }

  async get(i) {
    if (!this.cache.has(i)) this.cache.set(i, await createImageBitmap(this.blobs[i]));
    return this.cache.get(i);
  }

  // Draws image rows [top, top + h) at (0, 0) of ctx, scaled by k. Calls must
  // move down the image: parts above `top` are released.
  async draw(ctx, top, h, k) {
    for (let i = 0; i < this.blobs.length; i++) {
      const pTop = this.tops[i];
      const pBottom = pTop + this.heights[i];
      if (pBottom <= top) {
        this.release(i);
        continue;
      }
      if (pTop >= top + h) break;
      const bmp = await this.get(i);
      const y0 = Math.max(top, pTop);
      const y1 = Math.min(top + h, pBottom);
      ctx.drawImage(bmp, 0, y0 - pTop, bmp.width, y1 - y0, 0, (y0 - top) * k, bmp.width * k, (y1 - y0) * k);
      // Done with this part: free it now rather than holding every decoded
      // part (up to 256 MB each) until the end.
      if (y1 === pBottom) this.release(i);
    }
  }

  release(i) {
    const bmp = this.cache.get(i);
    if (bmp) {
      bmp.close();
      this.cache.delete(i);
    }
  }

  close() {
    for (const i of [...this.cache.keys()]) this.release(i);
  }
}
