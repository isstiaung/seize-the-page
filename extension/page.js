// Functions injected into the captured tab with chrome.scripting.executeScript.
// Each one is serialized on its own, so it must not use anything outside its
// own body. They share state through window.__seizeThePage, which lives in the
// extension's isolated world and is invisible to the page.
//
// Stitching model: every frame reports its "offset", the y position in the
// final image (CSS px) where the top of the captured area belongs. Offsets
// come from tracking one element of the page from frame to frame, so the
// image stays continuous even when the layout shifts while scrolling
// (shrinking headers, lazy content, scroll anchoring, scroll snapping).

// Lets you pick part of the page to capture: hover to outline an element,
// click to choose it, arrow keys to widen or narrow, Esc to cancel. Resolves
// true once picked (the element waits in window.__seizePick for pagePrepare).
export function pagePick() {
  window.__seizePickCancel?.();
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>
      .box{position:fixed;border:2px solid #4f7cff;background:rgb(79 124 255/.14);border-radius:3px;box-sizing:border-box;transition:all 70ms ease-out}
      .tip{position:fixed;left:50%;top:14px;transform:translateX(-50%);background:#16181d;color:#fff;font:13px/1.3 system-ui,-apple-system,sans-serif;padding:9px 13px;border-radius:9px;box-shadow:0 6px 20px rgb(0 0 0/.3);white-space:nowrap}
      kbd{font:inherit;font-weight:600;background:rgb(255 255 255/.14);border-radius:4px;padding:0 5px}
    </style><div class="box" hidden></div>
    <div class="tip">Click the part to capture · <kbd>↑</kbd> bigger · <kbd>↓</kbd> smaller · <kbd>Esc</kbd> cancel</div>`;
    document.documentElement.append(host);
    const box = shadow.querySelector('.box');
    let current = null;
    const narrower = [];
    const show = (el) => {
      current = el;
      const r = el.getBoundingClientRect();
      box.hidden = false;
      Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const block = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const onMove = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el === current || el === document.documentElement || narrower.includes(el)) return;
      narrower.length = 0;
      show(el);
    };
    const onClick = (e) => {
      block(e);
      if (e.type === 'click' && current) finish(current);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        block(e);
        finish(null);
      } else if (e.key === 'ArrowUp' && current?.parentElement && current.parentElement !== document.documentElement) {
        block(e);
        narrower.push(current);
        show(current.parentElement);
      } else if (e.key === 'ArrowDown' && narrower.length) {
        block(e);
        show(narrower.pop());
      } else if (e.key === 'Enter' && current) {
        block(e);
        finish(current);
      }
    };
    const onScroll = () => current && show(current);
    const events = [['pointermove', onMove], ['click', onClick], ['mousedown', onClick], ['mouseup', onClick], ['pointerdown', onClick], ['pointerup', onClick], ['keydown', onKey], ['scroll', onScroll]];
    for (const [type, fn] of events) addEventListener(type, fn, true);
    const finish = (el) => {
      for (const [type, fn] of events) removeEventListener(type, fn, true);
      host.remove();
      delete window.__seizePickCancel;
      window.__seizePick = el;
      resolve(!!el);
    };
    window.__seizePickCancel = () => finish(null);
  });
}

// Cancels a picker left open (the capture was stopped or timed out).
export function pageCancelPick() {
  window.__seizePickCancel?.();
}

// opts.element: capture only the element chosen with pagePick.
// opts.hideOverlays: hide cookie banners and chat widgets first.
export function pagePrepare(token, opts = {}) {
  // A previous capture that never finished (the worker died) left styles
  // behind; put them back before reading the page.
  if (window.__seizeThePage) {
    try {
      window.__seizeThePage.restoreAll();
    } catch {}
  }

  const doc = document.documentElement;
  const body = document.body;
  const root = document.scrollingElement || doc;

  if (window.visualViewport && Math.abs(window.visualViewport.scale - 1) > 0.01) {
    return { error: 'PINCH_ZOOM' };
  }
  const pick = opts.element ? window.__seizePick : null;
  delete window.__seizePick;
  if (opts.element && !pick?.isConnected) return { error: 'PICK_GONE' };

  const state = {
    token,
    restore: [],
    changed: new WeakSet(),
    hidden: new WeakSet(),
    scrolling: new WeakSet(),
    fixedSeen: new WeakMap(),
    seenLinks: new WeakSet(),
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    el: null,
    elScrollTop: 0,
    minScroll: 0,
    lastScrollHeight: 0,
    offset: 0,
    frame: -1,
    anchors: [],
    pick,
    pickBox: null,
    port: null,
    watchdog: 0,
  };

  const setStyle = (el, prop, value) => {
    state.restore.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  };
  state.setStyle = setStyle;

  state.restoreAll = () => {
    if (window.__seizeThePage !== state) return;
    delete window.__seizeThePage;
    clearTimeout(state.watchdog);
    for (const [el, prop, value, priority] of state.restore.reverse()) {
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    state.restore = [];
    if (state.el) state.el.scrollTop = state.elScrollTop;
    window.scrollTo({ left: state.scrollX, top: state.scrollY, behavior: 'instant' });
    try {
      state.port?.disconnect();
    } catch {}
  };
  // If no step arrives for a while, the worker is gone: restore the page.
  state.kick = () => {
    clearTimeout(state.watchdog);
    state.watchdog = setTimeout(state.restoreAll, 20_000);
  };
  window.__seizeThePage = state;
  state.kick();
  // The port closes when the extension's worker stops or reloads mid-capture.
  try {
    state.port = chrome.runtime.connect({ name: 'seize-the-page-capture' });
    state.port.onDisconnect.addListener(() => state.restoreAll());
  } catch {}

  for (const el of [doc, body]) {
    if (!el) continue;
    setStyle(el, 'scroll-behavior', 'auto');
    setStyle(el, 'scroll-snap-type', 'none');
    setStyle(el, 'overflow-anchor', 'none');
  }
  setStyle(doc, 'scrollbar-width', 'none');

  // Cookie banners, consent walls and chat widgets. Known tools are hidden
  // wherever they are; anything else only when it floats over the page
  // (fixed or sticky) and says what it is in its id, class, label or text.
  if (opts.hideOverlays) {
    const VENDORS = [
      '#onetrust-consent-sdk', '#onetrust-banner-sdk', '#CybotCookiebotDialog', '#CybotCookiebotDialogBodyUnderlay',
      '#didomi-host', '#didomi-notice', '#truste-consent-track', '#truste-consent-content', '.truste_overlay',
      '#qc-cmp2-container', '[id^="sp_message_container"]', '.osano-cm-window', '#termly-code-snippet-support',
      '#usercentrics-root', '#iubenda-cs-banner', '#cookie-law-info-bar', '.cky-consent-container', '#cmplz-cookiebanner-container',
      '.fc-consent-root', '#ccc', '.cc-window', '.cc-banner', '#cookiescript_injected', '#axeptio_overlay', '#klaro',
      '#intercom-container', '.intercom-lightweight-app', '#intercom-frame', '#drift-widget-container', '#drift-frame-controller',
      '.crisp-client', '#hubspot-messages-iframe-container', '#launcher', '#webWidget', '#tidio-chat', '#chat-widget-container',
      '#fc_frame', '#freshworks-container', '.olark-launch-button', '#olark-wrapper', '#tawkchat-container', '.zopim',
      '#beacon-container', '.helpcrunch-iframe-wrapper', '#lc_chat_layout', '#livechat-compact-container',
    ];
    // Not "cmp": Adobe's component library prefixes ordinary headers with it.
    const WORDS = /(^|[^a-z])(cookie|consent|gdpr|ccpa|privacy-?(banner|notice|bar)|chat-?(widget|launcher|bubble|button)|messenger-?(launcher|button)|live-?chat|newsletter-?(modal|popup))/i;
    const hide = (el) => !el.contains(pick) && setStyle(el, 'display', 'none');
    for (const sel of VENDORS) {
      for (const el of document.querySelectorAll(sel)) hide(el);
    }
    for (const el of document.querySelectorAll('body *')) {
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      if (el.contains(pick) || pick?.contains(el)) continue;
      const label = `${el.id} ${typeof el.className === 'string' ? el.className : ''} ${el.getAttribute('aria-label') || ''}`;
      const text = el.textContent.length < 2000 ? el.textContent : '';
      const r = el.getBoundingClientRect();
      const bar = r.height < innerHeight * 0.6 || r.width < innerWidth * 0.6;
      // A small button parked in a bottom corner that talks about chat or help.
      const corner = r.width <= 160 && r.height <= 160 && r.bottom > innerHeight - 200 && (r.left < 200 || r.right > innerWidth - 200);
      if (WORDS.test(label) || (bar && /\b(cookies?|consent)\b/i.test(text) && el.querySelector('button, a, [role=button]'))) hide(el);
      else if (corner && /chat|messag|support|help|assistant|contact/i.test(label)) hide(el);
      else if (el.tagName === 'IFRAME' && /chat|messenger|intercom|drift|zendesk|crisp|hubspot|tawk|tidio/i.test(`${el.title} ${el.src} ${el.id}`)) hide(el);
    }
  }

  // Choose what to scroll: the window, or the inner element that holds the
  // page (mail clients, docs and chat apps, or <body> itself in older CSS).
  const vw = innerWidth;
  const vh = innerHeight;
  const visibleArea = (el) => {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, vw) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return Math.max(0, w) * Math.max(0, h);
  };
  const isShown = (el) =>
    typeof el.checkVisibility !== 'function' ||
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });

  const windowRange = root.scrollHeight - root.clientHeight;
  let best = null;
  let bestScore = windowRange > 2 ? vw * vh * windowRange : 0;
  const scrollsY = (el) => {
    if (el.scrollHeight - el.clientHeight <= 2) return false;
    const oy = getComputedStyle(el).overflowY;
    return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
  };
  // A picked element is scrolled by whatever holds it: its nearest scrolling
  // ancestor, or else the window.
  const pickScroller = () => {
    for (let n = pick.parentElement; n && n !== body && n !== doc; n = n.parentElement) {
      if (scrollsY(n)) return n;
    }
    if (body && body !== root && scrollsY(body) && windowRange <= 2) return body;
    return null;
  };
  const candidates = pick ? [] : body ? [body, ...body.querySelectorAll('*')] : [];
  if (pick) best = pickScroller();
  for (const el of candidates) {
    const range = el.scrollHeight - el.clientHeight;
    if (range <= 2 || range <= windowRange) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
    if (!isShown(el)) continue;
    const area = visibleArea(el);
    if (area < vw * vh * 0.5) continue;
    const score = area * range;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  let crop;
  if (best && best !== root) {
    const el = best;
    state.el = el;
    state.elScrollTop = el.scrollTop;
    setStyle(el, 'scroll-behavior', 'auto');
    setStyle(el, 'scroll-snap-type', 'none');
    setStyle(el, 'overflow-anchor', 'none');
    setStyle(el, 'scrollbar-width', 'none');
    // Chat-style scrollers (flex column-reverse) count scrollTop from 0 at
    // the bottom down to negative values at the top.
    const start = el.scrollTop;
    el.scrollTop = -1;
    if (el.scrollTop < 0) state.minScroll = -(el.scrollHeight - el.clientHeight);
    el.scrollTop = start;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left + el.clientLeft);
    const y = Math.max(0, r.top + el.clientTop);
    crop = {
      x,
      y,
      width: Math.min(el.clientWidth, innerWidth - x),
      height: Math.min(el.clientHeight, innerHeight - y),
    };
  } else {
    crop = { x: 0, y: 0, width: innerWidth, height: innerHeight };
  }
  state.crop = crop;

  return {
    token,
    crop,
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    dpr: window.devicePixelRatio,
    total: state.el ? state.el.scrollHeight : root.scrollHeight,
    title: document.title,
    url: location.href,
    innerScroller: !!state.el,
  };
}

// Moves to the next frame and waits until it is ready to be captured.
// Returns { token, offset, done, links } or null if the capture state is gone
// (the page navigated or reloaded). allowMore: the capture may still take
// screens of newly loaded content, so wait briefly at the bottom for more.
export async function pageStep(token, allowMore = true) {
  const state = window.__seizeThePage;
  if (!state || state.token !== token) return null;
  state.kick();
  state.frame++;
  const first = state.frame === 0;
  const crop = state.crop;
  // The window can get shorter or taller mid-capture (an infobar, the
  // downloads bar). Frames follow its current height.
  const measureHeight = () => {
    crop.height = state.el ? Math.min(state.el.clientHeight, innerHeight - crop.y) : innerHeight;
  };
  measureHeight();
  const root = document.scrollingElement || document.documentElement;
  const scroller = state.el || root;

  const getScroll = () => (state.el ? state.el.scrollTop : window.scrollY);
  const setScroll = (y) => {
    if (state.el) state.el.scrollTop = y;
    else window.scrollTo({ left: 0, top: y, behavior: 'instant' });
  };
  // requestAnimationFrame stalls in hidden tabs; never wait on it forever.
  const frame = () => new Promise((r) => {
    const t = setTimeout(r, 100);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(t);
      r();
    }));
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Every element, including those inside open shadow roots.
  const allElements = function* (start) {
    for (const el of start.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* allElements(el.shadowRoot);
    }
  };

  const hasInteractiveChild = (layer) => {
    let n = 0;
    for (const child of layer.querySelectorAll('*')) {
      if (++n > 400) return true;
      if (getComputedStyle(child).pointerEvents === 'none') continue;
      const cr = child.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) return true;
    }
    return false;
  };

  // Sticky elements become relative so they stay where they sit in the flow
  // (relative keeps them a containing block for their absolute children).
  // Fixed elements (headers, chat bubbles, cookie bars) stay in the first
  // frame only, so they don't repeat down the screenshot.
  const neutralize = (hideFixed) => {
    let changed = false;
    const scrollNow = getScroll();
    for (const el of allElements(document)) {
      const cs = getComputedStyle(el);
      if (cs.position === 'sticky' && !state.changed.has(el)) {
        state.changed.add(el);
        state.setStyle(el, 'position', 'relative');
        for (const side of ['top', 'right', 'bottom', 'left']) state.setStyle(el, side, 'auto');
        changed = true;
      } else if (cs.position === 'fixed' && !state.hidden.has(el) && !state.scrolling.has(el)) {
        if (state.el && el.contains(state.el)) continue;
        if (state.pick && (el.contains(state.pick) || state.pick.contains(el))) continue;
        const r = el.getBoundingClientRect();
        const seen = state.fixedSeen.get(el);
        if (!seen) {
          state.fixedSeen.set(el, { top: r.top, scroll: scrollNow });
        } else if (seen.scroll !== scrollNow && Math.abs(r.top - seen.top + (scrollNow - seen.scroll)) <= 2) {
          // It moved up exactly as far as the page scrolled (a transformed
          // ancestor contains it), so it is ordinary content. Fixed elements
          // that shift for other reasons (a nav that snaps to top:0 once a
          // promo bar scrolls away, a bobbing chat bubble) are still hidden.
          state.scrolling.add(el);
          continue;
        }
        if (!hideFixed) continue;
        // Full-screen layers behind the content are backgrounds: keep them.
        // A click-through layer is kept only if nothing in it is interactive
        // (otherwise it is a container for floating widgets).
        const covers = r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9;
        const z = parseInt(cs.zIndex, 10);
        if (covers && (z < 0 || (cs.pointerEvents === 'none' && !hasInteractiveChild(el)))) continue;
        state.hidden.add(el);
        state.setStyle(el, 'transition', 'none');
        state.setStyle(el, 'opacity', '0');
        changed = true;
      }
    }
    return changed;
  };

  // Lazy images and entrance animations in view get up to 2s to finish.
  const settle = async () => {
    const deadline = Date.now() + 2000;
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > crop.y && r.top < crop.y + crop.height && r.right > crop.x && r.left < crop.x + crop.width;
    };
    const waits = [];
    for (const img of document.images) {
      if (!inView(img)) continue;
      if (!img.complete) {
        waits.push(new Promise((r) => {
          img.addEventListener('load', r, { once: true });
          img.addEventListener('error', r, { once: true });
        }).then(() => img.decode?.().catch(() => {})));
      }
    }
    for (const anim of document.getAnimations?.() || []) {
      const target = anim.effect?.target;
      if (anim.playState !== 'running' || !target || !(target instanceof Element)) continue;
      const end = anim.effect.getComputedTiming().endTime;
      if (!Number.isFinite(end) || end > 3000) continue;
      if (inView(target)) waits.push(anim.finished.catch(() => {}));
    }
    if (waits.length) await Promise.race([Promise.all(waits), sleep(Math.max(0, deadline - Date.now()))]);
  };

  // Elements spread over the current frame, remembered with their positions
  // in the image. When the layout changes between frames, the next frame is
  // placed where most of them say it belongs (one element alone can be
  // fooled by parallax or animation).
  const pickAnchors = () => {
    const anchors = [];
    const seen = new Set();
    for (const fy of [0.95, 0.75, 0.5, 0.25]) {
      for (const fx of [0.25, 0.5, 0.75]) {
        const stack = document.elementsFromPoint(crop.x + crop.width * fx, crop.y + crop.height * fy);
        for (const el of stack) {
          if (el === document.documentElement || el === document.body || el === state.el) continue;
          if (state.el && !state.el.contains(el)) continue;
          if (seen.has(el)) break;
          let fixed = false;
          for (let n = el; n && n !== document.body; n = n.parentElement) {
            if (getComputedStyle(n).position === 'fixed') {
              fixed = true;
              break;
            }
          }
          if (fixed) continue;
          seen.add(el);
          anchors.push({ el, imgTop: state.offset + (el.getBoundingClientRect().top - crop.y) });
          break;
        }
      }
    }
    return anchors;
  };

  const before = getScroll();
  // An element capture starts with the element's top at the top of the frame.
  const pickTop = () => before + (state.pick.getBoundingClientRect().top - crop.y);
  const target = first ? (state.pick ? Math.max(state.minScroll, pickTop()) : state.minScroll) : before + crop.height;
  setScroll(target);
  await frame();
  // Run the fixed/sticky pass after the page's own scroll handlers, and
  // again if it changed anything, since hiding one thing can reveal another.
  // A normal capture keeps fixed headers in its first frame; an element
  // capture never shows them over the element.
  const hideFixed = !first || !!state.pick;
  if (neutralize(hideFixed)) {
    await frame();
    if (neutralize(hideFixed)) await frame();
    // Un-sticking headers moves things; line the element up again.
    if (first && state.pick) {
      setScroll(getScroll() + (state.pick.getBoundingClientRect().top - crop.y));
      await frame();
    }
  }
  await settle();
  await sleep(60);

  let after = getScroll();
  if (!first) {
    if (after <= before + 0.5) {
      return { token, done: true };
    }
    // If the page's height didn't change, nothing shifted: the scroll
    // distance is exact. Otherwise follow the anchors' consensus.
    let offset = state.offset + (after - before);
    if (Math.abs(scroller.scrollHeight - state.lastScrollHeight) > 1) {
      const votes = state.anchors
        .filter((a) => a.el.isConnected)
        .map((a) => a.imgTop - (a.el.getBoundingClientRect().top - crop.y))
        .sort((a, b) => a - b);
      const median = votes.length ? votes[Math.floor(votes.length / 2)] : null;
      if (median !== null && median > state.offset) offset = median;
    }
    // If the layout shrank above us, the new frame starts past the end of
    // the previous one; scroll back to close the gap.
    const gap = offset - (state.offset + crop.height);
    if (gap > 1) {
      setScroll(after - gap);
      await frame();
      await sleep(30);
      const back = getScroll();
      offset -= after - back;
      after = back;
    }
    state.offset = offset;
  }

  // Links in view, in image coordinates, for clickable links in PDFs.
  const links = [];
  for (const a of document.querySelectorAll('a[href]')) {
    if (state.seenLinks.has(a)) continue;
    if (!/^(https?|mailto|ftp):/i.test(a.href)) continue;
    const r = a.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.bottom <= crop.y || r.top >= crop.y + crop.height || r.right <= crop.x || r.left >= crop.x + crop.width) continue;
    let hidden = false;
    for (let n = a; n; n = n.parentElement) {
      if (state.hidden.has(n)) {
        hidden = true;
        break;
      }
    }
    state.seenLinks.add(a);
    if (hidden) continue;
    links.push({
      href: a.href,
      x: r.left - crop.x,
      y: state.offset + (r.top - crop.y),
      w: r.width,
      h: r.height,
    });
  }

  measureHeight();
  state.anchors = pickAnchors();
  state.lastScrollHeight = scroller.scrollHeight;
  const maxScroll = () => state.minScroll + scroller.scrollHeight - (state.el ? state.el.clientHeight : root.clientHeight);
  let done = after >= maxScroll() - 1;
  // Where the element sits in the image (CSS px), measured in the first frame.
  if (first && state.pick) {
    const r = state.pick.getBoundingClientRect();
    state.pickBox = { x: r.left - crop.x, y: r.top - crop.y, w: r.width, h: r.height };
  }
  if (state.pickBox && state.offset + crop.height >= state.pickBox.y + state.pickBox.h - 0.5) done = true;
  // Feeds that only fetch when you near the bottom need a moment to load.
  if (done && allowMore && !state.pick) {
    const height = scroller.scrollHeight;
    for (let i = 0; i < 6 && done; i++) {
      await sleep(200);
      if (scroller.scrollHeight > height + 1) done = after >= maxScroll() - 1;
    }
  }
  return {
    token,
    offset: state.offset,
    done,
    total: state.offset + (scroller.scrollHeight - (after - state.minScroll)),
    links,
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    frameHeight: crop.height,
    pickBox: state.pickBox,
  };
}

export function pageRestore(token) {
  const state = window.__seizeThePage;
  if (state && (!token || state.token === token)) state.restoreAll();
}
