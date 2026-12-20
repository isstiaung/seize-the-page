// User options, synced through chrome.storage.sync. The default
// file names follow a common pattern: site, date and time.

export const DEFAULTS = {
  format: 'png', // 'png' | 'jpg': what Download and auto-download save
  paper: 'letter', // PDF page size, see PAPER
  pdfStamp: false, // print the page URL and capture time at the top of each PDF page
  pdfLinks: true, // keep the page's links clickable in the PDF
  smartBreaks: true, // end PDF pages in gaps between lines, not through them
  filename: 'screencapture-{url}-{date:yyyy-MM-dd-HH_mm_ss}',
  directory: '', // subfolder of Downloads (needs the downloads permission)
  saveAs: false, // always show the Save As dialog (needs the downloads permission)
  autoDownload: false, // skip the result tab and save straight away (needs the downloads permission)
  fitCopy: true, // shrink copied images to 25 megapixels so Google Docs and Slides accept them
  maxScreens: 10, // infinite scroll: screens to capture past the page's original bottom
  hideOverlays: true, // hide cookie banners, consent pop-ups and chat widgets while capturing
  delaySeconds: 3, // "Capture in N seconds"
};

// PDF page sizes in points (1/72 in), portrait.
export const PAPER = {
  letter: { label: 'US Letter', size: [612, 792] },
  legal: { label: 'US Legal', size: [612, 1008] },
  a4: { label: 'A4', size: [595.28, 841.89] },
};

export function paperSize(paper) {
  if (!paper || paper === 'full') return null;
  const [name, orientation] = paper.split('-');
  const entry = PAPER[name] || PAPER.letter;
  const [w, h] = entry.size;
  return orientation === 'landscape' ? [h, w] : [w, h];
}

export async function getSettings() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

export function setSettings(patch) {
  return chrome.storage.sync.set(patch);
}

// Builds a file name from a template. Tokens:
//   {url} {domain} {path} {title} {date:<format>}
// Date formats use luxon-style tokens: yyyy yy MM M dd d HH H hh h mm ss a,
// and 'quoted text' is copied as is.
export function formatFilename(template, capture, ext, partIndex, partCount) {
  const date = new Date(capture.createdAt);
  let u;
  try {
    u = new URL(capture.url);
  } catch {
    u = null;
  }
  const slug = (s) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
  const values = {
    url: slug(u ? `${u.host}${u.pathname}${u.search}` : capture.url || ''),
    domain: u ? u.hostname : '',
    path: slug(u ? u.pathname : ''),
    title: capture.title || '',
  };
  let name = (template || DEFAULTS.filename).replace(/\{(\w+)(?::([^}]*))?\}/g, (whole, key, arg) => {
    if (key === 'date') return formatDate(date, arg || 'yyyy-MM-dd-HH_mm_ss');
    return key in values ? values[key] : whole;
  });
  // Slice by characters, not UTF-16 units, so an emoji is never cut in half.
  name = sanitizeSegment([...sanitizeSegment(name)].slice(0, 180).join('')) || 'screencapture';
  const part = partCount > 1 && partIndex !== undefined ? `-${partIndex + 1}` : '';
  return `${name}${part}.${ext}`;
}

export function formatDate(d, format) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const h12 = d.getHours() % 12 || 12;
  const map = {
    yyyy: d.getFullYear(),
    yy: pad(d.getFullYear() % 100),
    MM: pad(d.getMonth() + 1),
    M: d.getMonth() + 1,
    dd: pad(d.getDate()),
    d: d.getDate(),
    HH: pad(d.getHours()),
    H: d.getHours(),
    hh: pad(h12),
    h: h12,
    mm: pad(d.getMinutes()),
    ss: pad(d.getSeconds()),
    a: d.getHours() < 12 ? 'AM' : 'PM',
  };
  return format.replace(/'([^']*)'|yyyy|yy|MM|M|dd|d|HH|H|hh|h|mm|ss|a/g, (tok, quoted) =>
    quoted !== undefined ? quoted : String(map[tok]),
  );
}

// A safe subfolder path under Downloads: no absolute paths, no "..".
export function sanitizeDirectory(dir) {
  return String(dir || '')
    .split(/[\\/]+/)
    .map((s) => sanitizeSegment(s).replace(/^\.+$/, '').replace(/\.(lnk|local|scf|url|exe|bat|cmd|com|pif)$/i, '_$1'))
    .filter(Boolean)
    .join('/');
}

// Makes one path segment acceptable to chrome.downloads on every OS:
// no control or invisible formatting characters (zero-width joiners, bidi
// marks, BOM), no reserved punctuation, no leading or trailing dots and
// spaces, and no Windows device names (CON, NUL, COM1…).
function sanitizeSegment(s) {
  const cleaned = String(s)
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]+/gu, '')
    .replace(/[<>:"/\\|?*~]+/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned) ? `_${cleaned}` : cleaned;
}
