// The editor on the result page: crop, blur, highlight, box, arrow and text,
// drawn over the screenshot as an SVG layer. Edits are kept as data (see
// edits.js) and saved by the caller through onChange.
import { COLORS, STROKE, TEXT_SIZE, HIGHLIGHT, orderedShapes, arrowHead, textOutline, blurPreview } from './edits.js';

const SVG = 'http://www.w3.org/2000/svg';
const TOOLS = ['crop', 'blur', 'highlight', 'box', 'arrow', 'text'];
const KEYS = { c: 'crop', b: 'blur', h: 'highlight', r: 'box', a: 'arrow', t: 'text' };

export function createEditor({ sheet, capture, onChange }) {
  const W = capture.width;
  const H = capture.height;
  const scale = capture.scale;
  let edits = normalize(capture.edits);
  let undo = [];
  let redo = [];
  let tool = null;
  let color = localStorage.getItem('editColor') || COLORS[0];
  if (!COLORS.includes(color)) color = COLORS[0];
  let selected = -1;
  let draft = null;
  let editing = false;
  let input = null;
  // Percent position of a rectangle on the sheet.
  const pct = (x, y, w, h) => pctIn(x, y, w, h, W, H);

  const blurLayer = el('div', { class: 'blur-layer' });
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'overlay');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  sheet.append(blurLayer, svg);

  // ---- rendering ----

  function render() {
    svg.replaceChildren();
    const shapes = edits.shapes;
    for (const s of orderedShapes(shapes)) svg.append(shapeNode(s, shapes.indexOf(s)));
    if (draft) svg.append(shapeNode(draft, -1, true));
    const crop = draft?.type === 'crop' ? draft : edits.crop;
    if (crop) svg.append(...cropNodes(crop));
    if (selected >= 0 && shapes[selected]) svg.append(selectionNode(shapes[selected]));
    renderBlurs();
  }

  let blurKey = '';
  function renderBlurs() {
    const blurs = edits.shapes.filter((s) => s.type === 'blur');
    const key = JSON.stringify(blurs);
    if (key === blurKey) return;
    blurKey = key;
    blurLayer.replaceChildren();
    for (const s of blurs) {
      const p = blurPreview(s, scale);
      // Show the squares only inside the blur's own rectangle.
      const box = el('div', { class: 'blur', style: pct(s.x, s.y, s.w, s.h) });
      p.canvas.style.cssText = `position:absolute;${pctIn(p.x - s.x, p.y - s.y, p.w, p.h, s.w, s.h)}`;
      box.append(p.canvas);
      blurLayer.append(box);
    }
  }

  function shapeNode(s, i, isDraft = false) {
    const g = document.createElementNS(SVG, 'g');
    if (i >= 0) g.dataset.i = i;
    if (isDraft) g.setAttribute('class', 'draft');
    const sw = STROKE * scale;
    if (s.type === 'crop') return g; // drawn by cropNodes
    if (s.type === 'blur') {
      const r = rect(s, { fill: isDraft ? 'rgb(0 0 0 / 0.08)' : 'transparent', class: 'hit-fill' });
      if (isDraft) r.setAttribute('stroke-dasharray', `${6 * scale} ${4 * scale}`), r.setAttribute('stroke', '#666'), r.setAttribute('stroke-width', scale);
      g.append(r);
    } else if (s.type === 'highlight') {
      g.append(rect(s, { fill: HIGHLIGHT, class: 'hit-fill', style: 'mix-blend-mode:multiply' }));
    } else if (s.type === 'box') {
      g.append(rect(s, { fill: 'none', stroke: 'transparent', 'stroke-width': sw * 4, class: 'hit-stroke' }));
      g.append(rect(s, { fill: 'none', stroke: s.color, 'stroke-width': sw, 'stroke-linejoin': 'round', class: 'no-hit' }));
    } else if (s.type === 'arrow') {
      const h = arrowHead(s, scale);
      g.append(node('line', { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, stroke: 'transparent', 'stroke-width': sw * 5, class: 'hit-stroke' }));
      g.append(node('line', { x1: s.x1, y1: s.y1, x2: h.base[0], y2: h.base[1], stroke: s.color, 'stroke-width': sw, 'stroke-linecap': 'round', class: 'no-hit' }));
      g.append(node('polygon', { points: [[s.x2, s.y2], h.left, h.right].map((p) => p.join(',')).join(' '), fill: s.color, class: 'hit-fill' }));
    } else if (s.type === 'text') {
      const size = TEXT_SIZE * scale;
      const t = node('text', {
        x: s.x, y: s.y, fill: s.color, stroke: textOutline(s.color), 'stroke-width': size * 0.22,
        'stroke-linejoin': 'round', 'paint-order': 'stroke', 'font-size': size, 'font-weight': 600,
        'dominant-baseline': 'text-before-edge', class: 'hit-fill text',
      });
      String(s.text).split('\n').forEach((line, n) => {
        const span = node('tspan', { x: s.x, dy: n ? size * 1.2 : 0 });
        span.textContent = line || ' ';
        t.append(span);
      });
      g.append(t);
    }
    return g;
  }

  function cropNodes(c) {
    const path = node('path', {
      d: `M0 0H${W}V${H}H0Z M${c.x} ${c.y}V${c.y + c.h}H${c.x + c.w}V${c.y}Z`,
      'fill-rule': 'evenodd', fill: 'rgb(10 12 16 / 0.62)', class: 'no-hit crop-mark',
    });
    const edge = rect(c, { fill: 'none', stroke: '#fff', 'stroke-width': 1.5, 'stroke-dasharray': '6 4', 'vector-effect': 'non-scaling-stroke', class: 'no-hit crop-mark' });
    return [path, edge];
  }

  function selectionNode(s) {
    const b = bounds(s);
    const pad = 6 * scale;
    return rect({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }, {
      fill: 'none', stroke: '#4f7cff', 'stroke-width': 1.5, 'stroke-dasharray': '5 4', 'vector-effect': 'non-scaling-stroke', class: 'no-hit',
    });
  }

  function bounds(s) {
    if (s.type === 'arrow') return { x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) };
    if (s.type === 'text') {
      const size = TEXT_SIZE * scale;
      const lines = String(s.text).split('\n');
      const longest = Math.max(...lines.map((l) => l.length));
      return { x: s.x, y: s.y, w: longest * size * 0.58, h: lines.length * size * 1.2 };
    }
    return s;
  }

  // ---- changes ----

  function commit(next) {
    undo.push(JSON.stringify(edits));
    if (undo.length > 200) undo.shift();
    redo = [];
    edits = next;
    changed();
  }

  function changed() {
    if (selected >= edits.shapes.length) selected = -1;
    render();
    onChange(structuredClone(edits));
    syncButtons();
  }

  function addShape(s) {
    commit({ ...edits, shapes: [...edits.shapes, s] });
  }

  function step(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(edits));
    edits = JSON.parse(from.pop());
    selected = -1;
    changed();
  }

  function removeSelected() {
    if (selected < 0) return;
    const shapes = edits.shapes.filter((_, i) => i !== selected);
    selected = -1;
    commit({ ...edits, shapes });
  }

  // ---- pointer input ----

  function toImage(e) {
    const r = svg.getBoundingClientRect();
    return {
      x: clamp(((e.clientX - r.left) / r.width) * W, 0, W),
      y: clamp(((e.clientY - r.top) / r.height) * H, 0, H),
    };
  }

  let lastPress = { i: -1, at: 0 };
  svg.addEventListener('pointerdown', (e) => {
    if (!editing || e.button !== 0) return;
    if (input) return commitText();
    const hit = e.target.closest('[data-i]');
    // A highlight or blur covers an area you may still want to mark up: with a
    // tool on, a drag over one draws and Text puts a note on it. A plain
    // click still selects it (see finish).
    const over = hit && tool && ['blur', 'highlight'].includes(edits.shapes[Number(hit.dataset.i)]?.type) ? Number(hit.dataset.i) : -1;
    if (hit && tool !== 'crop' && over < 0) {
      selected = Number(hit.dataset.i);
      // A second press on a note opens it. (Selecting redraws the layer, so
      // the browser never sees a double click on one element.)
      const again = lastPress.i === selected && e.timeStamp - lastPress.at < 450;
      lastPress = { i: selected, at: e.timeStamp };
      if (again && edits.shapes[selected]?.type === 'text') {
        e.preventDefault();
        return openText(edits.shapes[selected], selected);
      }
      render();
      syncButtons();
      return;
    }
    selected = -1;
    if (!tool) return render();
    const p = toImage(e);
    if (tool === 'text') {
      e.preventDefault();
      return openText(p);
    }
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    draft = tool === 'arrow' ? { type: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, color } : { type: tool, ox: p.x, oy: p.y, x: p.x, y: p.y, w: 0, h: 0, color };
    draft.over = tool === 'crop' ? -1 : over;
    render();
  });

  svg.addEventListener('pointermove', (e) => {
    if (!draft) return;
    const p = toImage(e);
    if (draft.type === 'arrow') {
      draft.x2 = p.x;
      draft.y2 = p.y;
    } else {
      draft.x = Math.min(draft.ox, p.x);
      draft.y = Math.min(draft.oy, p.y);
      draft.w = Math.abs(p.x - draft.ox);
      draft.h = Math.abs(p.y - draft.oy);
    }
    render();
  });

  const finish = () => {
    if (!draft) return;
    const d = draft;
    draft = null;
    const min = 6 * scale;
    if (d.type === 'arrow' ? Math.hypot(d.x2 - d.x1, d.y2 - d.y1) < min : d.w < min || d.h < min) {
      // Too small to be a mark: a click. On a highlight or blur, it selects it.
      if (d.over >= 0 && edits.shapes[d.over]) selected = d.over;
      render();
      return syncButtons();
    }
    if (d.type === 'arrow') return addShape(round({ type: 'arrow', x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, color: d.color }));
    const r = round({ x: d.x, y: d.y, w: d.w, h: d.h });
    if (d.type === 'crop') return commit({ ...edits, crop: r });
    addShape(d.type === 'box' ? { type: 'box', ...r, color: d.color } : { type: d.type, ...r });
  };
  svg.addEventListener('pointerup', finish);
  svg.addEventListener('pointercancel', () => {
    draft = null;
    render();
  });

  // ---- text ----

  function openText(at, replacing = -1) {
    closeText();
    const r = svg.getBoundingClientRect();
    const k = r.width / W;
    input = el('textarea', { class: 'text-input', rows: 1, spellcheck: 'false', 'aria-label': 'Note text' });
    input.value = replacing >= 0 ? at.text : '';
    input.dataset.replacing = replacing;
    input.dataset.x = at.x;
    input.dataset.y = at.y;
    const size = Math.max(10, TEXT_SIZE * scale * k);
    input.style.cssText = `left:${(at.x / W) * 100}%;top:${(at.y / H) * 100}%;font-size:${size}px;color:${replacing >= 0 ? at.color : color}`;
    const fit = () => {
      input.style.height = 'auto';
      input.style.height = `${input.scrollHeight}px`;
      input.style.width = `${Math.max(4, ...input.value.split('\n').map((l) => l.length + 2))}ch`;
    };
    input.addEventListener('input', fit);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitText();
      } else if (e.key === 'Escape') {
        closeText();
      }
    });
    input.addEventListener('blur', () => setTimeout(commitText, 0));
    sheet.append(input);
    fit();
    input.focus();
  }

  function commitText() {
    if (!input) return;
    const text = input.value.replace(/\s+$/, '');
    const replacing = Number(input.dataset.replacing);
    const at = { x: Number(input.dataset.x), y: Number(input.dataset.y) };
    closeText();
    const shapes = [...edits.shapes];
    if (replacing >= 0) {
      if (text) shapes[replacing] = { ...shapes[replacing], text };
      else shapes.splice(replacing, 1);
      commit({ ...edits, shapes });
    } else if (text) {
      addShape(round({ type: 'text', x: at.x, y: at.y, text, color }));
    }
  }

  function closeText() {
    const old = input;
    input = null;
    old?.remove();
  }

  // ---- toolbar ----

  const bar = document.getElementById('tools');
  const syncButtons = () => {
    for (const b of bar.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    for (const b of bar.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b.dataset.color === color));
    bar.querySelector('[data-edit=undo]').disabled = !undo.length;
    bar.querySelector('[data-edit=redo]').disabled = !redo.length;
    bar.querySelector('[data-edit=delete]').disabled = selected < 0;
    bar.querySelector('[data-edit=clear]').disabled = !edits.crop && !edits.shapes.length;
    svg.dataset.tool = tool || '';
  };

  const swatches = bar.querySelector('.swatches');
  for (const c of COLORS) {
    const b = el('button', { class: 'swatch', 'data-color': c, title: 'Colour for boxes, arrows and text', 'aria-label': `Colour ${c}` });
    b.style.setProperty('--c', c);
    swatches.append(b);
  }

  function setTool(t) {
    tool = tool === t ? null : t;
    selected = -1;
    render();
    syncButtons();
  }

  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool) return setTool(b.dataset.tool);
    if (b.dataset.color) {
      color = b.dataset.color;
      localStorage.setItem('editColor', color);
      const s = edits.shapes[selected];
      if (s && 'color' in s) {
        const shapes = [...edits.shapes];
        shapes[selected] = { ...s, color };
        commit({ ...edits, shapes });
      }
      return syncButtons();
    }
    const act = b.dataset.edit;
    if (act === 'undo') step(undo, redo);
    else if (act === 'redo') step(redo, undo);
    else if (act === 'delete') removeSelected();
    else if (act === 'clear') commit({ crop: null, shapes: [] });
  });

  document.addEventListener('keydown', (e) => {
    if (!editing || e.target.matches?.('input, textarea')) return;
    const key = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) step(redo, undo);
      else step(undo, redo);
    } else if ((e.metaKey || e.ctrlKey) && key === 'y') {
      e.preventDefault();
      step(redo, undo);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selected >= 0) {
        e.preventDefault();
        removeSelected();
      } else if (tool === 'crop' && edits.crop) {
        e.preventDefault();
        commit({ ...edits, crop: null });
      }
    } else if (e.key === 'Escape') {
      if (selected >= 0) selected = -1;
      else tool = null;
      render();
      syncButtons();
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && KEYS[key]) {
      setTool(KEYS[key]);
    }
  });

  render();
  syncButtons();

  return {
    setEditing(on) {
      editing = on;
      if (!on) {
        commitText();
        tool = null;
        selected = -1;
        draft = null;
        render();
        syncButtons();
      }
      sheet.classList.toggle('editing', on);
      bar.hidden = !on;
    },
    get editing() {
      return editing;
    },
    // Takes over edits made to the same capture in another tab.
    load(next) {
      if (Number(input?.dataset.replacing) >= 0) closeText();
      edits = normalize(next);
      undo = [];
      redo = [];
      selected = -1;
      draft = null;
      render();
      syncButtons();
    },
  };
}

// ---- helpers ----

function normalize(e) {
  return { crop: e?.crop || null, shapes: Array.isArray(e?.shapes) ? e.shapes.filter((s) => s && TOOLS.includes(s.type)) : [] };
}

function round(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) out[k] = typeof v === 'number' ? Math.round(v) : v;
  return out;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function node(tag, attrs) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

function rect(r, attrs) {
  return node('rect', { x: r.x, y: r.y, width: Math.max(0, r.w), height: Math.max(0, r.h), ...attrs });
}

function el(tag, attrs = {}) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

// Percent position of a rectangle inside a parent of size pw × ph.
function pctIn(x, y, w, h, pw, ph) {
  return `left:${(x / pw) * 100}%;top:${(y / ph) * 100}%;width:${(w / pw) * 100}%;height:${(h / ph) * 100}%`;
}
