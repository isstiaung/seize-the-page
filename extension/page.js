// Functions injected into the captured tab with chrome.scripting.executeScript.
// Each one is serialized on its own, so they must not reference anything
// outside their own body. They share state through window.__tallshot, which
// lives in the extension's isolated world and is invisible to the page.

// Measures the page, picks what to scroll, and neutralizes things that would
// otherwise repeat in every frame (scrollbars, sticky headers).
export function pagePrepare() {
  const doc = document.documentElement;
  const state = {
    restore: [],
    stuck: new WeakSet(),
    hidden: new WeakSet(),
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    el: null,
    elScrollTop: 0,
  };
  window.__tallshot = state;

  const setStyle = (el, prop, value) => {
    state.restore.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  };
  state.setStyle = setStyle;

  setStyle(doc, 'scroll-behavior', 'auto');
  setStyle(doc, 'scrollbar-width', 'none');

  // Most pages scroll the window. App-style pages (mail clients, docs, chat)
  // keep the window fixed and scroll one big inner element instead.
  const root = document.scrollingElement || doc;
  let el = null;
  if (root.scrollHeight - root.clientHeight <= 2) {
    let bestArea = 0;
    for (const cand of document.querySelectorAll('body *')) {
      if (cand.scrollHeight - cand.clientHeight <= 2) continue;
      const oy = getComputedStyle(cand).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const r = cand.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const area = Math.max(0, w) * Math.max(0, h);
      if (area > bestArea) {
        bestArea = area;
        el = cand;
      }
    }
    if (bestArea < innerWidth * innerHeight * 0.2) el = null;
  }

  let crop, total;
  if (el) {
    state.el = el;
    state.elScrollTop = el.scrollTop;
    setStyle(el, 'scroll-behavior', 'auto');
    setStyle(el, 'scrollbar-width', 'none');
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left + el.clientLeft);
    const y = Math.max(0, r.top + el.clientTop);
    crop = {
      x,
      y,
      width: Math.min(el.clientWidth, innerWidth - x),
      height: Math.min(el.clientHeight, innerHeight - y),
    };
    total = el.scrollHeight;
  } else {
    crop = { x: 0, y: 0, width: innerWidth, height: innerHeight };
    total = Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0);
  }

  return {
    crop,
    total,
    viewportWidth: innerWidth,
    title: document.title,
    url: location.href,
    innerScroller: !!el,
  };
}

// Scrolls to y (CSS px), waits for the frame to paint, and reports where the
// page actually landed (the last frame is usually clamped).
export async function pageScrollTo(y, hideFixed) {
  const state = window.__tallshot;
  if (state.el) {
    state.el.scrollTop = y;
  } else {
    window.scrollTo({ left: 0, top: y, behavior: 'instant' });
  }

  // Sticky elements become static so they stay where they sit in the flow.
  // Fixed elements (headers, chat bubbles, cookie bars) stay in the first
  // frame only, so they don't repeat down the screenshot.
  for (const el of document.querySelectorAll('body *')) {
    const pos = getComputedStyle(el).position;
    if (pos === 'sticky' && !state.stuck.has(el)) {
      state.stuck.add(el);
      state.setStyle(el, 'position', 'static');
    } else if (pos === 'fixed' && hideFixed && !state.hidden.has(el) && !(state.el && el.contains(state.el))) {
      state.hidden.add(el);
      state.setStyle(el, 'transition', 'none');
      state.setStyle(el, 'opacity', '0');
    }
  }

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 80));
  return state.el ? state.el.scrollTop : window.scrollY;
}

// Puts every style and the scroll position back the way the page had them.
export function pageRestore() {
  const state = window.__tallshot;
  if (!state) return;
  for (const [el, prop, value, priority] of state.restore.reverse()) {
    if (value) el.style.setProperty(prop, value, priority);
    else el.style.removeProperty(prop);
  }
  if (state.el) state.el.scrollTop = state.elScrollTop;
  window.scrollTo({ left: state.scrollX, top: state.scrollY, behavior: 'instant' });
  delete window.__tallshot;
}
