// Annotation model + renderers. One model, two outputs: SVG (on-screen) and Canvas 2D (export),
// so what you see in the editor is exactly what gets saved.
//
// All coordinates are image pixels. `k` = image px per CSS px (device pixel ratio of the capture),
// so a "4px" pen looks the same thickness it would on the original page.

export const FONT = `-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', 'Segoe UI', sans-serif`;

export const COLORS = ['#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#0A84FF', '#AF52DE', '#1C1C1E', '#FFFFFF'];

export const SIZE = {
  stroke: [2.5, 4, 7],
  hl: [12, 18, 28],
  text: [16, 22, 32],
  num: [11, 14, 19],
  mosaic: [6, 10, 16],
};

const LIGHT = new Set(['#FFFFFF', '#FFCC00']);
export const haloFor = (c) => (LIGHT.has(c) ? 'rgba(20,20,24,0.92)' : '#FFFFFF');
const inkOn = (c) => (LIGHT.has(c) ? '#1C1C1E' : '#FFFFFF');

const r1 = (v) => Math.round(v * 10) / 10;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const strokeW = (a, k) => (a.type === 'hl' ? SIZE.hl : SIZE.stroke)[a.s] * k;

// ---------- geometry helpers ----------

export function penPath(pts) {
  if (!pts.length) return '';
  const [x0, y0] = pts[0];
  if (pts.length === 1) return `M${r1(x0)} ${r1(y0)}L${r1(x0 + 0.1)} ${r1(y0)}`;
  let d = `M${r1(x0)} ${r1(y0)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    d += `Q${r1(ax)} ${r1(ay)} ${r1((ax + bx) / 2)} ${r1((ay + by) / 2)}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return d + `L${r1(lx)} ${r1(ly)}`;
}

function arrowGeom(a, k) {
  const w = SIZE.stroke[a.s] * k * 1.15;
  const dx = a.x2 - a.x1;
  const dy = a.y2 - a.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const head = Math.min(len * 0.6, w * 3.4 + 7 * k);
  const hw = head * 0.6;
  const bx = a.x2 - ux * head;
  const by = a.y2 - uy * head;
  const tail = w * 0.28;
  const shaft = w * 0.6;
  const pts = [
    [a.x1 + nx * tail, a.y1 + ny * tail],
    [bx + nx * shaft, by + ny * shaft],
    [bx + nx * hw - ux * head * 0.08, by + ny * hw - uy * head * 0.08],
    [a.x2, a.y2],
    [bx - nx * hw - ux * head * 0.08, by - ny * hw - uy * head * 0.08],
    [bx - nx * shaft, by - ny * shaft],
    [a.x1 - nx * tail, a.y1 - ny * tail],
  ];
  return { d: 'M' + pts.map((p) => `${r1(p[0])} ${r1(p[1])}`).join('L') + 'Z', join: w * 0.35, hw };
}

let mctx = null;
const measureCtx = () => (mctx ||= new OffscreenCanvas(4, 4).getContext('2d'));

export function textLayout(a, k) {
  const fs = SIZE.text[a.s] * k;
  const lh = fs * 1.3;
  const ctx = measureCtx();
  ctx.font = `700 ${fs}px ${FONT}`;
  const m = ctx.measureText('Hg가');
  const A = m.fontBoundingBoxAscent ?? fs * 0.92;
  const D = m.fontBoundingBoxDescent ?? fs * 0.24;
  const base = (lh - (A + D)) / 2 + A;
  const lines = (a.text || '').split('\n');
  const width = Math.max(fs * 0.3, ...lines.map((l) => ctx.measureText(l).width));
  return { fs, lh, base, lines, width, height: lines.length * lh };
}

export function annoBBox(a, k) {
  switch (a.type) {
    case 'pen':
    case 'hl': {
      const h = strokeW(a, k) / 2;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of a.pts) {
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      return { x: x0 - h, y: y0 - h, w: x1 - x0 + 2 * h, h: y1 - y0 + 2 * h };
    }
    case 'rect':
    case 'ellipse': {
      const h = strokeW(a, k) / 2;
      return { x: a.x - h, y: a.y - h, w: a.w + 2 * h, h: a.h + 2 * h };
    }
    case 'mosaic':
      return { x: a.x, y: a.y, w: a.w, h: a.h };
    case 'arrow': {
      const { hw } = arrowGeom(a, k);
      const x0 = Math.min(a.x1, a.x2) - hw, y0 = Math.min(a.y1, a.y2) - hw;
      return { x: x0, y: y0, w: Math.abs(a.x2 - a.x1) + 2 * hw, h: Math.abs(a.y2 - a.y1) + 2 * hw };
    }
    case 'text': {
      const L = textLayout(a, k);
      return { x: a.x, y: a.y, w: L.width, h: L.height };
    }
    case 'num': {
      const r = SIZE.num[a.s] * k;
      return { x: a.x - r, y: a.y - r, w: 2 * r, h: 2 * r };
    }
  }
  return { x: 0, y: 0, w: 0, h: 0 };
}

export function moveAnno(a, dx, dy) {
  if (a.pts) a.pts = a.pts.map(([x, y]) => [r1(x + dx), r1(y + dy)]);
  if ('x' in a) { a.x += dx; a.y += dy; }
  if ('x1' in a) { a.x1 += dx; a.y1 += dy; a.x2 += dx; a.y2 += dy; }
}

// ---------- SVG ----------

export function annoSVG(a, k, z = 1) {
  const c = a.color;
  switch (a.type) {
    case 'pen':
    case 'hl':
      return `<path d="${penPath(a.pts)}" fill="none" stroke="${c}" stroke-width="${r1(strokeW(a, k))}" stroke-linecap="round" stroke-linejoin="round"${a.type === 'hl' ? ' stroke-opacity="0.55"' : ''}/>`;
    case 'rect': {
      const w = strokeW(a, k);
      return `<rect x="${r1(a.x)}" y="${r1(a.y)}" width="${r1(a.w)}" height="${r1(a.h)}" rx="${r1(w * 1.3)}" fill="none" stroke="${c}" stroke-width="${r1(w)}" stroke-linejoin="round"/>`;
    }
    case 'ellipse':
      return `<ellipse cx="${r1(a.x + a.w / 2)}" cy="${r1(a.y + a.h / 2)}" rx="${r1(a.w / 2)}" ry="${r1(a.h / 2)}" fill="none" stroke="${c}" stroke-width="${r1(strokeW(a, k))}"/>`;
    case 'arrow': {
      const g = arrowGeom(a, k);
      return `<path d="${g.d}" fill="${c}" stroke="${c}" stroke-width="${r1(g.join)}" stroke-linejoin="round"/>`;
    }
    case 'text': {
      const L = textLayout(a, k);
      const spans = L.lines
        .map((l, i) => `<tspan x="${r1(a.x)}" y="${r1(a.y + L.base + i * L.lh)}">${esc(l) || ' '}</tspan>`)
        .join('');
      return `<text font-family="${FONT}" font-weight="700" font-size="${r1(L.fs)}" fill="${c}" stroke="${haloFor(c)}" stroke-width="${r1(L.fs * 0.18)}" stroke-linejoin="round" paint-order="stroke" style="white-space:pre">${spans}</text>`;
    }
    case 'num': {
      const r = SIZE.num[a.s] * k;
      return (
        `<circle cx="${r1(a.x)}" cy="${r1(a.y)}" r="${r1(r)}" fill="${c}" stroke="#FFFFFF" stroke-width="${r1(r * 0.16)}"/>` +
        `<text x="${r1(a.x)}" y="${r1(a.y)}" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-weight="800" font-size="${r1(r * 1.12)}" fill="${inkOn(c)}">${a.n}</text>`
      );
    }
    case 'mosaic':
      // the pixelated patch itself lives in an HTML canvas layer; only the in-progress outline is SVG
      return a.draft
        ? `<rect x="${r1(a.x)}" y="${r1(a.y)}" width="${r1(a.w)}" height="${r1(a.h)}" fill="rgba(120,120,135,0.28)" stroke="#FFFFFF" stroke-width="${r1(1.5 / z)}" stroke-dasharray="${r1(6 / z)} ${r1(4 / z)}"/>`
        : '';
  }
  return '';
}

export function hitSVG(a, k) {
  const pad = 10 * k;
  const open = `<g class="hit" data-id="${a.id}">`;
  switch (a.type) {
    case 'pen':
    case 'hl':
      return `${open}<path d="${penPath(a.pts)}" fill="none" stroke="transparent" stroke-width="${r1(strokeW(a, k) + pad)}" stroke-linecap="round"/></g>`;
    case 'rect':
      return `${open}<rect x="${r1(a.x)}" y="${r1(a.y)}" width="${r1(a.w)}" height="${r1(a.h)}" fill="none" stroke="transparent" stroke-width="${r1(strokeW(a, k) + pad)}"/></g>`;
    case 'ellipse':
      return `${open}<ellipse cx="${r1(a.x + a.w / 2)}" cy="${r1(a.y + a.h / 2)}" rx="${r1(a.w / 2)}" ry="${r1(a.h / 2)}" fill="none" stroke="transparent" stroke-width="${r1(strokeW(a, k) + pad)}"/></g>`;
    case 'arrow':
      return `${open}<path d="${arrowGeom(a, k).d}" fill="transparent" stroke="transparent" stroke-width="${r1(pad)}" stroke-linejoin="round"/></g>`;
    default: {
      const b = annoBBox(a, k);
      return `${open}<rect x="${r1(b.x)}" y="${r1(b.y)}" width="${r1(b.w)}" height="${r1(b.h)}" fill="transparent"/></g>`;
    }
  }
}

export function selectionSVG(a, k, z) {
  const b = annoBBox(a, k);
  const p = 5 / z;
  return `<rect class="sel" x="${r1(b.x - p)}" y="${r1(b.y - p)}" width="${r1(b.w + 2 * p)}" height="${r1(b.h + 2 * p)}" rx="${r1(4 / z)}" fill="rgba(10,132,255,0.06)" stroke="#0A84FF" stroke-width="${r1(1.5 / z)}" stroke-dasharray="${r1(5 / z)} ${r1(4 / z)}"/>`;
}

// ---------- Canvas 2D (export) ----------

export function drawAnno(ctx, a, k) {
  const c = a.color;
  ctx.save();
  switch (a.type) {
    case 'pen':
    case 'hl': {
      if (a.type === 'hl') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 0.55;
      }
      ctx.strokeStyle = c;
      ctx.lineWidth = strokeW(a, k);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(new Path2D(penPath(a.pts)));
      break;
    }
    case 'rect': {
      const w = strokeW(a, k);
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.roundRect(a.x, a.y, a.w, a.h, Math.min(w * 1.3, a.w / 2, a.h / 2));
      ctx.stroke();
      break;
    }
    case 'ellipse':
      ctx.strokeStyle = c;
      ctx.lineWidth = strokeW(a, k);
      ctx.beginPath();
      ctx.ellipse(a.x + a.w / 2, a.y + a.h / 2, Math.max(0.1, a.w / 2), Math.max(0.1, a.h / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'arrow': {
      const g = arrowGeom(a, k);
      const path = new Path2D(g.d);
      ctx.fillStyle = c;
      ctx.strokeStyle = c;
      ctx.lineWidth = g.join;
      ctx.lineJoin = 'round';
      ctx.fill(path);
      ctx.stroke(path);
      break;
    }
    case 'text': {
      const L = textLayout(a, k);
      ctx.font = `700 ${L.fs}px ${FONT}`;
      ctx.textBaseline = 'alphabetic';
      ctx.lineJoin = 'round';
      ctx.lineWidth = L.fs * 0.18;
      ctx.strokeStyle = haloFor(c);
      ctx.fillStyle = c;
      L.lines.forEach((l, i) => {
        const y = a.y + L.base + i * L.lh;
        ctx.strokeText(l, a.x, y);
        ctx.fillText(l, a.x, y);
      });
      break;
    }
    case 'num': {
      const r = SIZE.num[a.s] * k;
      ctx.beginPath();
      ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
      ctx.lineWidth = r * 0.16;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();
      ctx.font = `800 ${r * 1.12}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = inkOn(c);
      ctx.fillText(String(a.n), a.x, a.y + r * 0.04);
      break;
    }
  }
  ctx.restore();
}
