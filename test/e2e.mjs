// End-to-end test: loads a copy of the extension into Chromium, captures test
// pages, and checks the stitched images pixel by pixel.
//   npm install && npx playwright install chromium && npm test
// Set CHROME_PATH to use a different Chromium build.
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'seize-the-page-e2e-'));
const OUT = process.env.OUT_DIR || path.join(TMP, 'out');
fs.mkdirSync(OUT, { recursive: true });

// A copy of the extension with host access and a hook to start a capture
// directly, since a test can't click the toolbar button.
const EXT = path.join(TMP, 'ext');
fs.cpSync(path.join(HERE, '..', 'extension'), EXT, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['<all_urls>'];
manifest.permissions.push('debugger'); // phone width, granted up front
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(manifest));
fs.appendFileSync(path.join(EXT, 'background.js'), `
import { getCapture as __get } from './db.js';
self.__test = async (url, opts) => {
  const [tab] = await chrome.tabs.query({ url });
  const rec = await __get((await captureTab(tab, opts)).id);
  const parts = [];
  for (const b of rec.parts) {
    const buf = new Uint8Array(await b.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    parts.push(btoa(s));
  }
  return { id: rec.id, edits: rec.edits || null, width: rec.width, height: rec.height, scale: rec.scale, truncated: rec.truncated, stopReason: rec.stopReason, maxScreens: rec.maxScreens, links: rec.links, parts };
};
`);

const bandColor = (i) => [ (i * 53) % 200 + 30, (i * 97) % 200 + 30, (i * 151) % 200 + 30 ];
const rgb = (c) => `rgb(${c.join(',')})`;

const windowPage = `<!doctype html><html><head><style>
body{margin:0;font:20px sans-serif} .b{height:200px} header{position:fixed;top:0;left:0;right:0;height:50px;background:#ff0000;z-index:9}
nav{position:sticky;top:0;height:40px;background:#8000ff}
</style></head><body><header></header><a href="https://example.com/linked" style="position:absolute;left:10px;top:2500px;width:100px;height:20px"></a>
${Array.from({length:3},(_,i)=>`<div class=b style="background:${rgb(bandColor(i))}"></div>`).join('')}
<nav></nav>
${Array.from({length:37},(_,i)=>`<div class=b style="background:${rgb(bandColor(i+3))}"></div>`).join('')}
</body></html>`;

const innerPage = `<!doctype html><html><head><style>
html,body{margin:0;height:100%;overflow:hidden} .top{height:60px;background:#ff0000}
.s{height:calc(100% - 60px);overflow:auto} .b{height:150px}
</style></head><body><div class=top></div><div class=s>
${Array.from({length:30},(_,i)=>`<div class=b style="background:${rgb(bandColor(i))}"></div>`).join('')}
</div></body></html>`;

const longPage = `<!doctype html><html><head><style>body{margin:0}.b{height:200px}</style></head><body>
${Array.from({length:150},(_,i)=>`<div class=b style="background:${rgb(bandColor(i))}"></div>`).join('')}</body></html>`;

// An endless feed: 4000px at first, and 1000px more whenever you near the bottom.
const feedPage = `<!doctype html><html><head><style>body{margin:0}.b{height:200px}</style></head><body><div id=feed>
${Array.from({length:20},(_,i)=>`<div class=b style="background:${rgb(bandColor(i))}"></div>`).join('')}</div>
<script>let n=20;addEventListener('scroll',()=>{if(scrollY+innerHeight>document.documentElement.scrollHeight-300){for(let k=0;k<5;k++){const d=document.createElement('div');d.className='b';d.style.background='rgb('+[(n*53)%200+30,(n*97)%200+30,(n*151)%200+30]+')';feed.append(d);n++;}}})</script></body></html>`;

// Pages from the adversarial reviews: each once broke the stitching.
const band = (i, h = 100) => `<div style="height:${h}px;background:${rgb(bandColor(i))}"></div>`;
const extraPages = {
  // A fixed nav that sits under a promo bar, then snaps to top:0 once scrolled.
  '/shift-nav': `<!doctype html><style>body{margin:0;padding-top:100px}#promo{position:absolute;top:0;left:0;right:0;height:40px;background:#0a0}
    #nav{position:fixed;top:40px;left:0;right:0;height:60px;background:#f00}#nav.s{top:0}</style>
    <div id=promo></div><div id=nav></div>${Array.from({ length: 40 }, (_, i) => band(i)).join('')}
    <script>addEventListener('scroll',()=>nav.classList.toggle('s',scrollY>40))</script>`,
  // A 700px parallax section whose picture moves at 60% of the scroll speed.
  '/parallax': `<!doctype html><style>body{margin:0}#sec{position:relative;height:700px;overflow:hidden}#pic{position:absolute;left:0;right:0;top:-300px;height:1300px;background:linear-gradient(#400,#f00)}</style>
    ${Array.from({ length: 10 }, (_, i) => band(i)).join('')}<div id=sec><div id=pic></div></div>${Array.from({ length: 30 }, (_, i) => band(10 + i)).join('')}
    <script>addEventListener('scroll',()=>{const t=sec.getBoundingClientRect().top;pic.style.transform='translateY('+(-t*0.4)+'px)'})</script>`,
  // A tall element further down, under a fixed red header.
  '/element': `<!doctype html><style>body{margin:0}header{position:fixed;top:0;left:0;right:0;height:60px;background:#f00;z-index:5}#t{margin:0 100px;width:600px}</style>
    <header></header>${Array.from({ length: 15 }, (_, i) => band(i)).join('')}<div id=t>${Array.from({ length: 12 }, (_, i) => band(20 + i)).join('')}</div>${Array.from({ length: 15 }, (_, i) => band(40 + i)).join('')}`,
  // Cookie banner, consent wall from a known vendor, and a chat bubble.
  '/overlays': `<!doctype html><style>body{margin:0}
    .cookie-banner{position:fixed;left:0;right:0;bottom:0;height:120px;background:#f0f;z-index:9}
    #onetrust-banner-sdk{position:fixed;left:0;top:0;width:400px;height:200px;background:#0ff;z-index:9}
    #chatbox{position:fixed;right:20px;bottom:20px;width:60px;height:60px;border-radius:30px;background:#ff0;z-index:10}</style>
    ${Array.from({ length: 30 }, (_, i) => band(i)).join('')}
    <div class=cookie-banner>We use cookies <button>Accept</button></div><div id=onetrust-banner-sdk></div>
    <div id=chatbox aria-label="Open chat"></div>`,
  // Green at phone width, red on a desktop.
  '/responsive': `<!doctype html><meta name=viewport content="width=device-width"><style>body{margin:0;background:#f00}div{height:3000px}@media (max-width:500px){body{background:#0a0}}</style><div></div>`,
  // A menu that opens a moment after the capture is asked for.
  '/menu': `<!doctype html><style>body{margin:0}#m{display:none;height:300px;background:#00f}</style><div id=m></div>${Array.from({ length: 10 }, (_, i) => band(i)).join('')}`,
  // "Lines of text": 34px stripes of short dark strokes (busy across every
  // row, like letters) with 14px blank gaps, 48px apart.
  '/lines': `<!doctype html><style>body{margin:0;background:#fff}i{display:block;height:34px;margin-bottom:14px;background:repeating-linear-gradient(90deg,#222 0 5px,#fff 5px 9px)}</style>${'<i></i>'.repeat(120)}`,
  // A chat-style scroller (column-reverse): scrollTop runs negative.
  '/chat': `<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}#s{height:100%;overflow:auto;display:flex;flex-direction:column-reverse}</style>
    <div id=s><div>${Array.from({ length: 40 }, (_, i) => band(i)).join('')}</div></div>`,
};

const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), {
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chromium' }),
  headless: true,
  viewport: null,
  // Keep the test browser off the real GPU: big test captures in a GPU-backed
  // headless Chrome can use up macOS's GPU memory and crash other browsers'
  // GPU processes on the same Mac. Software rendering gives the same pixels.
  args: ['--disable-gpu', '--use-angle=swiftshader', '--force-device-scale-factor=2', '--window-size=1200,900', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('http://seize.test/**', (route) => {
  const u = new URL(route.request().url());
  route.fulfill({ contentType: 'text/html', body: u.pathname === '/inner' ? innerPage : u.pathname === '/long' ? longPage : u.pathname === '/feed' ? feedPage : extraPages[u.pathname] || windowPage });
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');

let failures = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) failures++; };
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 6);

async function run(urlPath, opts, during) {
  const page = await ctx.newPage();
  const url = 'http://seize.test' + urlPath;
  await page.goto(url);
  await page.evaluate(() => window.scrollTo(0, 333));
  await page.bringToFront();
  const t0 = Date.now();
  let res;
  if (during) {
    // Start the capture, act on the page while it runs, then collect it.
    await sw.evaluate(([u, o]) => { self.__pending = self.__test(u, o); self.__pending.catch(() => {}); }, [url, opts]);
    await during(page);
    res = await sw.evaluate(() => self.__pending);
  } else {
    res = await sw.evaluate(([u, o]) => self.__test(u, o), [url, opts]);
  }
  console.log(`${urlPath}: ${res.width}x${res.height} scale=${res.scale} parts=${res.parts.length} in ${Date.now() - t0}ms`);
  const imgs = res.parts.map((b, i) => {
    const buf = Buffer.from(b, 'base64');
    fs.writeFileSync(`${OUT}/${urlPath.slice(1) || 'window'}-${i}.png`, buf);
    return PNG.sync.read(buf);
  });
  const px = (x, y) => { // y in device px over all parts
    for (const im of imgs) { if (y < im.height) { const o = (y * im.width + x) * 4; return [im.data[o], im.data[o+1], im.data[o+2]]; } y -= im.height; }
  };
  const scrollY = await page.evaluate(() => window.scrollY);
  return { res, px, page, scrollY, ms: Date.now() - t0 };
}

{ // window-scrolling page
  const { res, px, page, scrollY } = await run('/');
  const s = res.scale;
  check(s === 2, 'scale is devicePixelRatio');
  const iw = await page.evaluate(() => innerWidth);
  check(res.width === iw * s, `width matches viewport without scrollbar (${res.width / s} css px)`);
  check(res.height === 8040 * s, `height matches page (got ${res.height / s} css px)`);
  check(scrollY === 333, 'scroll position restored');
  check(near(px(100, 20 * s), [255, 0, 0]), 'fixed header in first frame');
  // every band in its place, header not repeated
  let bandsOk = true, redRepeats = 0, purple = 0;
  for (let i = 0; i < 40; i++) {
    const top = i * 200 + (i >= 3 ? 40 : 0);
    const c = px(600, Math.round((top + 100) * s));
    if (!near(c, bandColor(i))) { bandsOk = false; console.log('  band', i, c, bandColor(i)); }
  }
  for (let y = 60 * s; y < res.height; y += 10) {
    const c = px(600, y);
    if (near(c, [255, 0, 0])) redRepeats++;
    if (near(c, [128, 0, 255])) purple++;
  }
  check(bandsOk, 'all 40 bands at the correct positions');
  check(redRepeats === 0, `fixed header does not repeat (${redRepeats} rows)`);
  check(Math.abs(purple * 10 - 40 * s) <= 10, `sticky nav appears once (${purple * 10 / s} css px)`);
  const headerBack = await page.evaluate(() => getComputedStyle(document.querySelector('header')).opacity);
  check(headerBack === '1', 'fixed header restored after capture');
}

{ // inner-scroller page
  const { res, px } = await run('/inner');
  const s = res.scale;
  check(res.height === 4500 * s, `inner scroller full height (got ${res.height / s} css px)`);
  let ok = true;
  for (let i = 0; i < 30; i++) {
    const c = px(600, Math.round((i * 150 + 75) * s));
    if (!near(c, bandColor(i))) { ok = false; console.log('  band', i, c, bandColor(i)); }
  }
  check(ok, 'all 30 inner bands at the correct positions');
}

{ // very tall page splits into several images
  const { res, px } = await run('/long');
  const s = res.scale;
  check(res.parts.length > 1, `split into ${res.parts.length} parts`);
  check(res.height === 30000 * s, `long page full height (got ${res.height / s} css px)`);
  let ok = true;
  for (let i = 0; i < 150; i++) for (const off of [2, 100, 198]) {
    const c = px(300, Math.round((i * 200 + off) * s));
    if (!near(c, bandColor(i))) { ok = false; console.log('  band', i, off, c, bandColor(i)); }
  }
  check(ok, 'all 150 bands correct, including across part boundaries');
}

{ // result page renders
  const page = await ctx.newPage();
  const extId = new URL(sw.url()).host;
  const id = (await sw.evaluate(async () => { const [t] = await chrome.tabs.query({ url: 'http://seize.test/' }); return null; }), null);
  await page.goto(`chrome-extension://${extId}/capture.html?error=${encodeURIComponent('Test error')}`);
  check((await page.textContent('#notice')) === 'Test error', 'error page shows message');
}

{ // result page with a real capture + downloads in each format and paper size
  for (const pg of ctx.pages()) await pg.close();
  const p = await ctx.newPage();
  await p.goto('http://seize.test/');
  await p.bringToFront();
  const res = await sw.evaluate((u) => self.__test(u), 'http://seize.test/');
  const l = res.links.find((x) => x.href === 'https://example.com/linked');
  check(l && Math.abs(l.y - 2500) < 1 && Math.abs(l.x - 10) < 1, `link recorded at its page position (${JSON.stringify(l)})`);
  const extId = new URL(sw.url()).host;
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`chrome-extension://${extId}/capture.html?id=${res.id}`);
  await page.waitForSelector('#stage img');
  await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth));
  await page.screenshot({ path: `${OUT}/result-page.png` });
  const grab = async (action, label) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`button[data-action=${action}]`)]);
    const file = `${OUT}/${label}-${dl.suggestedFilename()}`;
    await dl.saveAs(file);
    return file;
  };
  const png = await grab('download', 'dl');
  check(/^screencapture-seize-test-\d{4}-\d\d-\d\d-\d\d_\d\d_\d\d\.png$/.test(png.split('/').pop().slice(3)), `default file name: ${png.split('/').pop().slice(3)}`);
  check(fs.readFileSync(png).subarray(1, 4).toString() === 'PNG', 'primary download is PNG');
  const jpg = await grab('alt', 'alt');
  check(fs.readFileSync(jpg)[0] === 0xff && jpg.endsWith('.jpg'), 'alt download is JPG');
  for (const paper of ['letter', 'a4-landscape', 'full']) {
    await sw.evaluate((v) => chrome.storage.sync.set(v), { paper, pdfStamp: true, pdfLinks: true });
    await page.reload();
    await page.waitForSelector('#stage img');
    const pdf = await grab('pdf', paper);
    fs.copyFileSync(pdf, `${OUT}/paper-${paper}.pdf`);
    const bytes = fs.readFileSync(pdf).toString('latin1');
    check(bytes.startsWith('%PDF-') && bytes.includes('/URI (https://example.com/linked)'), `${paper} PDF written, with the clickable link`);
  }
  // copy: multi-part capture copies as one image scaled under 25 MP
  const p2 = await ctx.newPage();
  await p2.goto('http://seize.test/long');
  await p2.bringToFront();
  const long = await sw.evaluate((u) => self.__test(u), 'http://seize.test/long');
  const cp = await ctx.newPage();
  await cp.goto(`chrome-extension://${extId}/capture.html?id=${long.id}`);
  await cp.bringToFront();
  await cp.waitForSelector('#stage img');
  const copied = await cp.evaluate(async () => {
    const { getCapture } = await import('./db.js');
    const { exportClipboard } = await import('./export.js');
    const rec = await getCapture(new URLSearchParams(location.search).get('id'));
    const r = await exportClipboard(rec, true);
    const b = await createImageBitmap(r.blob);
    return { w: b.width, h: b.height, scaled: r.scaled, partial: r.partial };
  });
  check(copied.w * copied.h <= 25_000_000 && !copied.partial && copied.scaled, `copy joins parts and fits 25 MP (${copied.w}x${copied.h})`);
  // library + options pages
  const lib = await ctx.newPage();
  await lib.setViewportSize({ width: 1300, height: 900 });
  await lib.goto(`chrome-extension://${extId}/files.html`);
  await lib.waitForSelector('.card');
  const cards = await lib.locator('.card').count();
  check(cards >= 3, `library lists captures (${cards})`);
  await lib.screenshot({ path: `${OUT}/library.png` });
  const opt = await ctx.newPage();
  await opt.setViewportSize({ width: 1000, height: 1100 });
  await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.waitForFunction(() => document.getElementById('filename').value.length > 0);
  await opt.selectOption('#paper', 'legal');
  await opt.waitForTimeout(200);
  const stored = await sw.evaluate(() => chrome.storage.sync.get('paper'));
  check(stored.paper === 'legal', 'options page saves changes');
  await opt.screenshot({ path: `${OUT}/options.png`, fullPage: true });
}

{ // infinite scroll: whole original page plus at most N more screens
  for (const pg of ctx.pages()) await pg.close();
  await sw.evaluate(() => chrome.storage.sync.set({ maxScreens: 3 }));
  const { res, page } = await run('/feed');
  const s = res.scale;
  const vh = await page.evaluate(() => innerHeight);
  const h = res.height / s;
  check(res.truncated && res.stopReason === 'limit' && res.maxScreens === 3, `feed stops at the limit (${res.stopReason}, max ${res.maxScreens})`);
  check(h > 4000 + 2 * vh && h <= 4000 + 3 * vh + 1, `feed image is the original 4000px plus 3 screens or less (${h} css px, screen ${vh})`);
  await sw.evaluate(() => chrome.storage.sync.remove('maxScreens'));
  const { DEFAULTS } = await import(new URL('../extension/settings.js', import.meta.url));
  const def = DEFAULTS.maxScreens;
  check(def === 10, `default limit is 10 more screens (${def})`);
}

{ // pressing the button again stops the capture and keeps what was captured
  for (const pg of ctx.pages()) await pg.close();
  const page = await ctx.newPage();
  await page.goto('http://seize.test/long');
  await page.bringToFront();
  await sw.evaluate((u) => { self.__pending = self.__test(u); self.__pending.catch(() => {}); }, 'http://seize.test/long');
  await new Promise((r) => setTimeout(r, 2500));
  await sw.evaluate(async (u) => { const [tab] = await chrome.tabs.query({ url: u }); chrome.action.onClicked.dispatch(tab); }, 'http://seize.test/long');
  const res = await sw.evaluate(() => self.__pending);
  const h = res.height / res.scale;
  check(res.stopReason === 'stopped' && h > 0 && h < 30000, `second press stops and keeps a partial capture (${h} css px of 30000)`);
  const restored = await page.evaluate(() => document.documentElement.getAttribute('style'));
  check(!restored, 'page styles restored after stopping');
}

{ // pages that once broke the stitching
  for (const pg of ctx.pages()) await pg.close();
  const bandsAt = (px, s, list) => list.every(([i, y]) => near(px(600, Math.round(y * s)), bandColor(i)));
  {
    const { res, px } = await run('/shift-nav');
    const s = res.scale;
    let red = 0;
    for (let y = 0; y < res.height; y += 2) if (near(px(600, y), [255, 0, 0])) red += 2;
    check(Math.abs(red / s - 60) <= 2, `a fixed nav that shifts on scroll appears once (${red / s} css px of red)`);
    check(bandsAt(px, s, Array.from({ length: 40 }, (_, i) => [i, 100 + i * 100 + 50])), 'shift-nav page bands in place');
  }
  {
    const { res, px } = await run('/parallax');
    const s = res.scale;
    const list = [...Array.from({ length: 10 }, (_, i) => [i, i * 100 + 50]), ...Array.from({ length: 30 }, (_, i) => [10 + i, 1700 + i * 100 + 50])];
    check(res.height / s === 4700 && bandsAt(px, s, list), `parallax section loses nothing (${res.height / s} css px of 4700)`);
  }
  {
    const { res, px } = await run('/chat');
    const s = res.scale;
    check(res.height / s === 4000 && bandsAt(px, s, Array.from({ length: 40 }, (_, i) => [i, i * 100 + 50])), `chat-style scroller captured in full (${res.height / s} css px of 4000)`);
  }
}

{ // capture modes: an element, cleaned-up overlays, a countdown, phone width
  for (const pg of ctx.pages()) await pg.close();
  {
    const { res, px } = await run('/element', { element: true }, async (page) => {
      await page.waitForTimeout(600);
      await page.evaluate(() => window.scrollTo(0, 1500));
      await page.waitForTimeout(200);
      const r = await page.locator('#t > div').nth(3).boundingBox();
      await page.mouse.move(r.x + 50, r.y + 50);
      await page.keyboard.press('ArrowUp'); // from one band up to the whole #t
      await page.mouse.click(r.x + 50, r.y + 50).catch(() => {});
    });
    const s = res.scale;
    const c = res.edits?.crop;
    check(!!c && c.w === 600 * s && Math.abs(c.h - 1200 * s) <= 2, `element capture crops to the element (${c && `${c.w / s}x${c.h / s}`} css px)`);
    const list = Array.from({ length: 12 }, (_, i) => [20 + i, i * 100 + 50]);
    check(c && list.every(([i, y]) => near(px(c.x + 300 * s, c.y + y * s), bandColor(i))), 'element image is the element, band by band, with no fixed header over it');
  }
  {
    const { res, px, page } = await run('/overlays');
    const s = res.scale;
    let found = [];
    for (let y = 0; y < res.height; y += 10) {
      for (const x of [200, 600, res.width / s - 50]) {
        const v = px(Math.round(x * s), y);
        for (const [name, col] of [['cookie banner', [255, 0, 255]], ['consent box', [0, 255, 255]], ['chat bubble', [255, 255, 0]]]) if (near(v, col) && !found.includes(name)) found.push(name);
      }
    }
    check(!found.length, `cookie banner, consent box and chat bubble hidden (${found.join(', ') || 'none seen'})`);
    check(await page.evaluate(() => getComputedStyle(document.querySelector('.cookie-banner')).display !== 'none'), 'banner is back after the capture');
  }
  {
    await sw.evaluate(() => chrome.storage.sync.set({ delaySeconds: 2 }));
    const { res, px, ms } = await run('/menu', { delay: true }, async (page) => {
      await page.waitForTimeout(700);
      await page.evaluate(() => { document.getElementById('m').style.display = 'block'; });
    });
    check(ms >= 2000 && near(px(100, 100), [0, 0, 255]), `countdown waits, and the menu opened meanwhile is in the image (${ms} ms)`);
    await sw.evaluate(() => chrome.storage.sync.set({ delaySeconds: 3 }));
  }
  {
    const { res, px, page } = await run('/responsive', { phone: true });
    check(res.scale === 3 && res.width === 393 * 3, `phone width: 393 css px at 3x (${res.width / res.scale} at ${res.scale}x)`);
    check(near(px(100, 100), [0, 170, 0]) && near(px(100, res.height - 10), [0, 170, 0]), 'phone width: the page used its phone layout top to bottom');
    check(await page.evaluate(() => innerWidth) > 500, 'phone width: the tab is back to desktop width afterwards');
  }
  {
    // Chrome's debugging bar is still closing now, so the window changes
    // height during this capture. Every band must still be in place.
    const { res, px } = await run('/long');
    const s2 = res.scale;
    const bad = Array.from({ length: 150 }, (_, i) => i).filter((i) => !near(px(600, Math.round((i * 200 + 100) * s2)), bandColor(i)));
    check(res.height === 30000 * s2 && !bad.length, `capture while the window height changes stays seamless (${res.height / s2} css px, ${bad.length} bands off)`);
  }
}

{ // smart PDF page breaks land in the gaps between lines
  for (const pg of ctx.pages()) await pg.close();
  const { res } = await run('/lines');
  const extId = new URL(sw.url()).host;
  const pg = await ctx.newPage();
  await pg.goto(`chrome-extension://${extId}/options.html`);
  const heights = await pg.evaluate(async (id) => {
    const { getCapture } = await import('./db.js');
    const { exportPdf } = await import('./export.js');
    const cap = await getCapture(id);
    const base = { filename: 'x', paper: 'letter', pdfStamp: false, pdfLinks: false };
    return {
      smart: (await exportPdf(cap, { ...base, smartBreaks: true })).pageHeights,
      plain: (await exportPdf(cap, { ...base, smartBreaks: false })).pageHeights,
    };
  }, res.id);
  const s = res.scale;
  const inGap = (list) => {
    const out = [];
    let y = 0;
    for (const h of list.slice(0, -1)) { y += h; out.push(((y / s) % 48) >= 34); }
    return out;
  };
  const smart = inGap(heights.smart);
  check(smart.length >= 3 && smart.every(Boolean), `smart page breaks all fall between lines (${smart.length} breaks)`);
  check(inGap(heights.plain).some((ok) => !ok), 'without smart breaks, some pages cut through a line');
  await pg.close();
}

{ // the editor: crop, blur, box, arrow and text, drawn with the mouse
  for (const pg of ctx.pages()) await pg.close();
  const { res } = await run('/');
  const extId = new URL(sw.url()).host;
  const ed = await ctx.newPage();
  await ed.setViewportSize({ width: 1200, height: 900 });
  await ed.goto(`chrome-extension://${extId}/capture.html?id=${res.id}&edit=1`);
  await ed.waitForSelector('.sheet.editing svg');
  const box = await ed.locator('.sheet').boundingBox();
  const W = res.width, H = res.height;
  // Image pixel -> point on screen.
  const at = (x, y) => [box.x + (x / W) * box.width, box.y + (y / H) * box.height];
  const drag = async (tool, [x1, y1], [x2, y2]) => {
    await ed.click(`[data-tool=${tool}]`);
    await ed.mouse.move(...at(x1, y1));
    await ed.mouse.down();
    await ed.mouse.move(...at((x1 + x2) / 2, (y1 + y2) / 2), { steps: 4 });
    await ed.mouse.move(...at(x2, y2), { steps: 4 });
    await ed.mouse.up();
  };
  await drag('crop', [100, 100], [2000, 1300]);
  await drag('blur', [200, 200], [800, 500]);
  await drag('box', [900, 200], [1500, 600]);
  await drag('arrow', [300, 900], [900, 1100]);
  await ed.click('[data-tool=text]');
  await ed.mouse.click(...at(1000, 800));
  await ed.keyboard.type('Hello');
  await ed.keyboard.press('Enter');
  check(await ed.locator('svg g[data-i]').count() === 4, 'editor holds four marks');
  check((await ed.textContent('#size')).includes('(cropped)'), 'size line says cropped');
  await ed.waitForTimeout(600); // edits save after 300 ms

  // Reload: the edits are still there.
  await ed.reload();
  await ed.waitForSelector('.sheet svg g[data-i]');
  check(await ed.locator('svg g[data-i]').count() === 4, 'edits survive a reload');

  const out = await ed.evaluate(async (id) => {
    const { getCapture } = await import('./db.js');
    const { exportImages, exportPdf } = await import('./export.js');
    const cap = await getCapture(id);
    const [file] = await exportImages(cap, { filename: 'x', format: 'png' });
    const pdf = await exportPdf(cap, { filename: 'x', paper: 'full', pdfStamp: false, pdfLinks: true });
    const buf = new Uint8Array(await file.blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { png: btoa(s), crop: cap.edits.crop, pdfBytes: pdf.blob.size };
  }, res.id);
  const img = PNG.sync.read(Buffer.from(out.png, 'base64'));
  fs.writeFileSync(`${OUT}/edited.png`, Buffer.from(out.png, 'base64'));
  const { crop } = out;
  const P = (x, y) => { const o = ((y - crop.y) * img.width + (x - crop.x)) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]]; };
  check(Math.abs(img.width - 1900) <= 6 && Math.abs(img.height - 1200) <= 6 && img.width === crop.w && img.height === crop.h,
    `export is cropped (${img.width}x${img.height}, asked ~1900x1200)`);
  // Blur: the band edge at y=400 (device px) falls inside a blur square, so
  // that square is a mix of the two band colours, flat all over.
  const mix = P(500, 405);
  check(!near(mix, bandColor(0)) && !near(mix, bandColor(1)) && near(P(490, 395), mix) && near(P(510, 415), mix),
    `blur turns the area into flat squares (${mix})`);
  check(near(P(150, 450), bandColor(1)) || near(P(150, 450), [255, 0, 0]), 'outside the blur is untouched');
  const red = [229, 56, 59];
  check(near(P(1200, 200), red), `box edge drawn (${P(1200, 200)})`);
  check(near(P(600, 1000), red), `arrow drawn (${P(600, 1000)})`);
  let ink = 0;
  for (let y = 800; y < 850; y++) for (let x = 1000; x < 1220; x++) if (near(P(x, y), red)) ink++;
  check(ink > 200, `text drawn (${ink} red pixels)`);
  check(out.pdfBytes > 1000, 'cropped, marked-up PDF exports');
  await ed.close();
}

await ctx.close();
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
console.log(`Images and downloads: ${OUT}`);
process.exit(failures ? 1 : 0);
