// A minimal PDF writer with no dependencies. Each page holds one JPEG image,
// and optionally lines of Helvetica text and clickable links.
//
// pages: [{
//   width, height,                                      page size in points
//   image: { jpeg, pxWidth, pxHeight, x, y, w, h },     placement in points, origin bottom-left
//   texts: [{ x, y, size, str }],
//   links: [{ rect: [x1, y1, x2, y2], uri }],
// }]
export function buildPdf(pages) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let length = 0;
  let nextId = 1;
  const alloc = () => nextId++;
  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const obj = (n, ...body) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    for (const part of body) push(part);
    push('\nendobj\n');
  };
  const num = (n) => (Math.round(n * 100) / 100).toString();

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const catalogId = alloc();
  const pagesId = alloc();
  const needsFont = pages.some((p) => p.texts?.length);
  const fontId = needsFont ? alloc() : 0;
  const pageIds = pages.map(() => alloc());

  obj(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  obj(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  if (needsFont) obj(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  pages.forEach((p, i) => {
    const imageId = alloc();
    const contentId = alloc();
    const linkIds = (p.links || []).map(() => alloc());

    const img = p.image;
    let content = `q ${num(img.w)} 0 0 ${num(img.h)} ${num(img.x)} ${num(img.y)} cm /Im0 Do Q`;
    for (const t of p.texts || []) {
      content += `\nBT /F1 ${num(t.size)} Tf 0.4 g ${num(t.x)} ${num(t.y)} Td (${pdfString(t.str)}) Tj ET`;
    }
    const contentBytes = enc.encode(content);

    const resources = `/Resources << /XObject << /Im0 ${imageId} 0 R >>${needsFont ? ` /Font << /F1 ${fontId} 0 R >>` : ''} >>`;
    const annots = linkIds.length ? ` /Annots [${linkIds.map((id) => `${id} 0 R`).join(' ')}]` : '';
    obj(
      pageIds[i],
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(p.width)} ${num(p.height)}] ${resources} /Contents ${contentId} 0 R${annots} >>`,
    );
    obj(contentId, `<< /Length ${contentBytes.length} >>\nstream\n`, contentBytes, '\nendstream');
    obj(
      imageId,
      `<< /Type /XObject /Subtype /Image /Width ${img.pxWidth} /Height ${img.pxHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpeg.length} >>\nstream\n`,
      img.jpeg,
      '\nendstream',
    );
    (p.links || []).forEach((link, j) => {
      const r = link.rect.map(num).join(' ');
      obj(linkIds[j], `<< /Type /Annot /Subtype /Link /Rect [${r}] /Border [0 0 0] /A << /S /URI /URI (${pdfString(asciiUri(link.uri))}) >> >>`);
    });
  });

  const count = nextId;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}

// PDF literal strings: escape the delimiters and keep to printable ASCII
// (the text is written as UTF-8 bytes, which match WinAnsi only for ASCII).
function pdfString(s) {
  return String(s)
    .replace(/[^\x20-\x7e]/g, (c) => (c === '…' ? '...' : '?'))
    .replace(/[\\()]/g, (c) => `\\${c}`);
}

function asciiUri(uri) {
  return String(uri).replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
}
