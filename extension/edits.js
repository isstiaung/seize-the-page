// Edits made on the result page: a crop and annotations. They are stored next
// to the capture, never burned into it, so the original stays as captured and
// every export draws them fresh.
//
// Coordinates are in pixels of the original capture (device pixels). Sizes of
// strokes and text are in CSS pixels and get multiplied by the capture's scale.
//
//   edits = {
//     crop: { x, y, w, h } | null,
//     shapes: [
//       { type: 'blur' | 'highlight' | 'box', x, y, w, h, color? },
//       { type: 'arrow', x1, y1, x2, y2, color },
//       { type: 'text', x, y, text, color },
//     ],
//   }

export const COLORS = ['#e5383b', '#f59f00', '#2f9e44', '#1c7ed6', '#16181d', '#ffffff'];
export const STROKE = 3; // CSS px
export const TEXT_SIZE = 22; // CSS px
export const BLUR_BLOCK = 14; // CSS px: size of each blur square
export const HIGHLIGHT = 'rgb(255 214 10 / 0.45)';

export function hasEdits(edits) {
  return !!edits && (!!edits.crop || (edits.shapes?.length ?? 0) > 0);
}

// The rectangle of the original capture that the output shows.
export function outputRect(capture) {
  const c = capture.edits?.crop;
  return c ? { x: c.x, y: c.y, w: c.w, h: c.h } : { x: 0, y: 0, w: capture.width, h: capture.height };
}

// Blur, then highlights, then the rest in the order drawn: blur only ever
// hides page content, never your own arrows and notes.
export function orderedShapes(shapes = []) {
  const rank = (s) => (s.type === 'blur' ? 0 : s.type === 'highlight' ? 1 : 2);
  return shapes.map((s, i) => [s, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([s]) => s);
}

// Draws the shapes onto ctx, which holds a band of the output: original pixel
// (ox, oy) sits at (0, 0) and everything is scaled by k. scale is the
// capture's device pixel ratio.
export function drawShapes(ctx, shapes, { ox, oy, k, scale }) {
  const px = (v) => v * scale * k; // CSS px -> canvas px
  const X = (x) => (x - ox) * k;
  const Y = (y) => (y - oy) * k;
  for (const s of orderedShapes(shapes)) {
    ctx.save();
    if (s.type === 'blur') {
      pixelate(ctx, X(s.x), Y(s.y), s.w * k, s.h * k, Math.max(2, px(BLUR_BLOCK)), X(0), Y(0));
    } else if (s.type === 'highlight') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = HIGHLIGHT;
      ctx.fillRect(X(s.x), Y(s.y), s.w * k, s.h * k);
    } else if (s.type === 'box') {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = px(STROKE);
      ctx.lineJoin = 'round';
      ctx.strokeRect(X(s.x), Y(s.y), s.w * k, s.h * k);
    } else if (s.type === 'arrow') {
      const head = arrowHead(s, scale);
      ctx.strokeStyle = ctx.fillStyle = s.color;
      ctx.lineWidth = px(STROKE);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(X(s.x1), Y(s.y1));
      ctx.lineTo(X(head.base[0]), Y(head.base[1]));
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(X(s.x2), Y(s.y2));
      ctx.lineTo(X(head.left[0]), Y(head.left[1]));
      ctx.lineTo(X(head.right[0]), Y(head.right[1]));
      ctx.closePath();
      ctx.fill();
    } else if (s.type === 'text') {
      ctx.font = `600 ${px(TEXT_SIZE)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = textOutline(s.color);
      ctx.lineWidth = px(TEXT_SIZE) * 0.22;
      const lines = String(s.text).split('\n');
      lines.forEach((line, i) => {
        const y = Y(s.y) + i * px(TEXT_SIZE) * 1.2;
        ctx.strokeText(line, X(s.x), y);
        ctx.fillStyle = s.color;
        ctx.fillText(line, X(s.x), y);
      });
    }
    ctx.restore();
  }
}

// The arrowhead's three corners, in original pixels. Shared by the editor's
// preview so both draw the same arrow.
export function arrowHead(s, scale) {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len = Math.hypot(dx, dy) || 1;
  const size = Math.min(len * 0.6, (STROKE * 5 + 4) * scale);
  const ux = dx / len;
  const uy = dy / len;
  const bx = s.x2 - ux * size;
  const by = s.y2 - uy * size;
  const half = size * 0.55;
  return { base: [bx, by], left: [bx - uy * half, by + ux * half], right: [bx + uy * half, by - ux * half] };
}

// A dark outline around light text and a white one around dark text, so a
// note stays readable on any page.
export function textOutline(color) {
  const n = parseInt(color.slice(1), 16);
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum > 150 ? 'rgb(0 0 0 / 0.75)' : 'rgb(255 255 255 / 0.9)';
}

// Replaces a rectangle of ctx with big flat squares. The squares line up on a
// grid anchored at (gx, gy) (the image's origin), so a blur split across two
// bands of an export still lines up. Squares are averaged, not just sampled,
// so text underneath can't be read back.
function pixelate(ctx, x, y, w, h, block, gx, gy) {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(cw, Math.ceil(x + w));
  const y1 = Math.min(ch, Math.ceil(y + h));
  if (x1 <= x0 || y1 <= y0) return;
  const src = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  const d = src.data;
  const W = x1 - x0;
  const H = y1 - y0;
  // Grid lines, relative to x0/y0.
  const startX = x0 - (((x0 - gx) % block) + block) % block;
  const startY = y0 - (((y0 - gy) % block) + block) % block;
  for (let by = startY; by < y1; by += block) {
    const ry0 = Math.max(0, Math.round(by) - y0);
    const ry1 = Math.min(H, Math.round(by + block) - y0);
    if (ry1 <= ry0) continue;
    for (let bx = startX; bx < x1; bx += block) {
      const rx0 = Math.max(0, Math.round(bx) - x0);
      const rx1 = Math.min(W, Math.round(bx + block) - x0);
      if (rx1 <= rx0) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = ry0; yy < ry1; yy++) {
        for (let xx = rx0, i = (yy * W + rx0) * 4; xx < rx1; xx++, i += 4) {
          r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
        }
      }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      for (let yy = ry0; yy < ry1; yy++) {
        for (let xx = rx0, i = (yy * W + rx0) * 4; xx < rx1; xx++, i += 4) {
          d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(src, x0, y0);
}

// The same squares for the editor's preview, from the page images on screen.
// parts: [{ img, top, height }] in original pixels. Returns a small canvas,
// one pixel per square, to be stretched over the area with
// image-rendering: pixelated.
export function blurPreview(parts, s, scale) {
  const block = Math.max(2, BLUR_BLOCK * scale);
  const gx0 = Math.floor(s.x / block) * block;
  const gy0 = Math.floor(s.y / block) * block;
  const cols = Math.max(1, Math.ceil((s.x + s.w - gx0) / block));
  const rows = Math.max(1, Math.ceil((s.y + s.h - gy0) / block));
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const p of parts) {
    const y0 = Math.max(gy0, p.top);
    const y1 = Math.min(gy0 + rows * block, p.top + p.height);
    if (y1 <= y0) continue;
    ctx.drawImage(p.img, gx0, y0 - p.top, cols * block, y1 - y0, 0, (y0 - gy0) / block, cols, (y1 - y0) / block);
  }
  return { canvas, x: gx0, y: gy0, w: cols * block, h: rows * block };
}
