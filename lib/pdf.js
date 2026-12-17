// Minimal PDF writer: one JPEG image per page (DCTDecode), no dependencies.
// pages: [{ jpeg: Uint8Array, w, h (pixels), pw, ph (page size in pt), drawH (image height in pt) }]

const enc = new TextEncoder();

function utf16hex(str) {
  let hex = 'FEFF';
  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code > 0xffff) {
      const c = code - 0x10000;
      hex += (0xd800 + (c >> 10)).toString(16).padStart(4, '0');
      hex += (0xdc00 + (c & 0x3ff)).toString(16).padStart(4, '0');
    } else {
      hex += code.toString(16).padStart(4, '0');
    }
  }
  return hex.toUpperCase();
}

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function buildPdf(pages, { title = '' } = {}) {
  const chunks = [];
  const offsets = [];
  let offset = 0;
  const push = (data) => {
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(bytes);
    offset += bytes.length;
  };
  const num = (v) => String(Math.round(v * 100) / 100);
  const obj = (id, write) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n`);
    write();
    push('\nendobj\n');
  };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const pageId = (i) => 4 + i * 3;
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () =>
    push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`)
  );
  obj(3, () => push(`<< /Title <${utf16hex(title)}> /Producer (Hanjang) /CreationDate (D:${pdfDate()}) >>`));

  pages.forEach((p, i) => {
    const pid = pageId(i);
    const cid = pid + 1;
    const iid = pid + 2;
    obj(pid, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.pw)} ${num(p.ph)}] ` +
          `/Resources << /XObject << /Im${i} ${iid} 0 R >> >> /Contents ${cid} 0 R >>`
      )
    );
    const content = `q ${num(p.pw)} 0 0 ${num(p.drawH)} 0 ${num(p.ph - p.drawH)} cm /Im${i} Do Q`;
    obj(cid, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(iid, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`
      );
      push(p.jpeg);
      push('\nendstream');
    });
  });

  const size = 4 + pages.length * 3;
  const xrefAt = offset;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let i = 1; i < size; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
