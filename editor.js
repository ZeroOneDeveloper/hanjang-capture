import { getCapture, getFrames, updateCapture } from './lib/db.js';
import { COLORS, SIZE, FONT, annoSVG, hitSVG, selectionSVG, drawAnno, annoBBox, moveAnno, textLayout, haloFor } from './lib/annotate.js';
import { buildPdf } from './lib/pdf.js';
import { ICONS } from './lib/icons.js';

const $ = (s) => document.querySelector(s);
const R = Math.round;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const E = {
  stage: $('#stage'), sheet: $('#sheet'), content: $('#content'), tiles: $('#tiles'), mosaics: $('#mosaics'),
  hl: $('#layer-hl'), an: $('#layer-an'), text: $('#text-input'),
  cropUi: $('#crop-ui'), cropBox: $('#crop-box'), cropbar: $('#cropbar'), cropSize: $('#crop-size'),
  dock: $('#dock'), zoomLabel: $('#zoom-label'), toasts: $('#toasts'), loading: $('#loading'),
  title: $('#title'), meta: $('#meta'), fav: $('#fav'), src: $('#open-src'),
  banner: $('#banner'), bannerText: $('#banner-text'), quality: $('#quality'),
};

const captureId = decodeURIComponent(location.hash.slice(1));
const PAD = { top: 36, side: 40, bottom: 128 };
const ZOOM_STEPS = [10, 15, 25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400];
const MAX_SIDE = 32000;
const MAX_AREA = 160e6;
const TOOLS = [
  { id: 'select', label: '선택·이동', key: 'V' },
  { id: 'crop', label: '자르기', key: 'C' },
  '|',
  { id: 'pen', label: '펜', key: 'P' },
  { id: 'hl', label: '형광펜', key: 'H' },
  { id: 'rect', label: '사각형', key: 'R' },
  { id: 'ellipse', label: '원', key: 'O' },
  { id: 'arrow', label: '화살표', key: 'A' },
  { id: 'text', label: '텍스트', key: 'T' },
  { id: 'num', label: '번호 스티커', key: 'N' },
  { id: 'mosaic', label: '모자이크', key: 'M' },
];
const COLOR_NAMES = ['빨강', '주황', '노랑', '초록', '파랑', '보라', '검정', '흰색'];

let rec = null;
let geo = null;
let blobs = [];
const tiles = [];
const doc = { annos: [], crop: null };
const undoStack = [];
const redoStack = [];
let saved = '';
let tool = 'select';
let color = COLORS[0];
let size = 1;
let zoomMode = 'fit';
let zoomPct = 100;
let z = 1;
let hq = true;
let selectedId = null;
let draft = null;
let drag = null;
let cropDraft = null;
let textEdit = null;
let nextId = 1;
let lastPointer = null;
let autoRaf = 0;
let spaceHeld = false;
let pan = null;

init().catch((err) => {
  console.error(err);
  fail('캡처를 여는 중 문제가 생겼어요.');
});

// =====================================================================
// boot
// =====================================================================

async function init() {
  if (!captureId) return fail('캡처 정보를 찾을 수 없어요.');
  rec = await getCapture(captureId);
  if (!rec) return fail('이 캡처는 삭제됐거나 찾을 수 없어요.');
  blobs = (await getFrames(captureId)) || [];
  if (!blobs.length) return fail('캡처 이미지가 비어 있어요.');
  geo = rec.geo;

  doc.annos = rec.edits?.annos || [];
  doc.crop = rec.edits?.crop || null;
  nextId = doc.annos.reduce((m, a) => Math.max(m, a.id), 0) + 1;
  saved = snapshot();

  document.title = `${rec.title || '캡처'} — 한장`;
  renderHeader();
  renderBanner();
  buildTiles();
  buildDock();
  bindEvents();
  for (const svg of [E.hl, E.an]) svg.setAttribute('viewBox', `0 0 ${geo.W} ${geo.H}`);
  E.quality.hidden = !(geo.scale > 1.2);

  layout();
  syncMosaics();
  updateDockState();
  requestAnimationFrame(() => E.loading.classList.add('gone'));
}

function fail(msg) {
  E.loading.classList.add('failed');
  $('#loading-text').textContent = msg;
  E.title.textContent = '캡처를 열 수 없어요';
}

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

function renderHeader() {
  E.title.textContent = rec.title || host(rec.url) || '제목 없는 페이지';
  E.title.title = rec.title || '';
  if (rec.favicon && /^(https?:|data:)/.test(rec.favicon)) {
    E.fav.src = rec.favicon;
    E.fav.hidden = false;
    E.fav.onerror = () => (E.fav.hidden = true);
  }
  if (/^https?:/.test(rec.url)) {
    E.src.href = rec.url;
    E.src.hidden = false;
  }
  renderMeta();
}

function renderMeta() {
  if (!geo) return;
  const r = outRect();
  const d = new Date(rec.createdAt);
  const when = `${d.getMonth() + 1}월 ${d.getDate()}일 ${d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}`;
  const parts = [host(rec.url), `${R(r.w * outK()).toLocaleString()} × ${R(r.h * outK()).toLocaleString()} px`, when].filter(Boolean);
  E.meta.textContent = parts.join(' · ');
  if (doc.crop) {
    const pill = document.createElement('span');
    pill.className = 'pill';
    pill.textContent = '잘림';
    E.meta.append(pill);
  }
}

function renderBanner() {
  let msg = '';
  if (rec.partial) msg = '캡처를 중간에 멈춰서, 멈춘 곳까지만 담았어요.';
  else if (rec.note === 'fallback') msg = '이 페이지는 스크롤 캡처가 막혀 있어서 보이는 영역만 담았어요.';
  else if (rec.truncated) msg = '페이지가 너무 길어서 위쪽 60,000px까지만 담았어요.';
  if (!msg) return;
  E.bannerText.textContent = msg;
  E.banner.hidden = false;
  $('#banner-x').addEventListener('click', () => (E.banner.hidden = true));
  setTimeout(() => (E.banner.hidden = true), 9000);
}

function buildTiles() {
  const frag = document.createDocumentFragment();
  geo.frames.forEach((f, i) => {
    const tile = document.createElement('div');
    tile.className = 'tile';
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    if (i > 3) img.loading = 'lazy';
    img.src = URL.createObjectURL(blobs[i]);
    tile.append(img);
    frag.append(tile);
    tiles.push({ tile, img, f });
  });
  E.tiles.append(frag);
}

function buildDock() {
  let h = '';
  for (const t of TOOLS) {
    if (t === '|') {
      h += '<span class="sep"></span>';
      continue;
    }
    h += `<button class="tool" data-tool="${t.id}" data-tip="${t.label}  ${t.key}">${ICONS[t.id]}</button>`;
  }
  h += '<span class="sep"></span><div class="swatches">';
  COLORS.forEach((c, i) => {
    h += `<button class="swatch" data-color="${c}" style="--c:${c}" data-tip="${COLOR_NAMES[i]}  ${i + 1}"></button>`;
  });
  h += '</div><span class="sep"></span><div class="sizes">';
  ['가늘게  [', '보통', '굵게  ]'].forEach((l, i) => {
    h += `<button class="size" data-size="${i}" data-tip="${l}"><i style="--d:${[5, 8, 12][i]}px"></i></button>`;
  });
  h += '</div><span class="sep"></span>';
  h += `<button class="tool" data-act="undo" data-tip="실행 취소  ${MOD}Z">${ICONS.undo}</button>`;
  h += `<button class="tool" data-act="redo" data-tip="다시 실행  ${MOD}⇧Z">${ICONS.redo}</button>`;
  h += `<button class="tool" data-act="delete" data-tip="선택 삭제  ⌫">${ICONS.trash}</button>`;
  h += `<button class="tool" data-act="reset" data-tip="편집 모두 지우기">${ICONS.reset}</button>`;
  E.dock.innerHTML = h;
}

function updateDockState() {
  for (const b of E.dock.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
  for (const b of E.dock.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b.dataset.color === color));
  for (const b of E.dock.querySelectorAll('[data-size]')) b.setAttribute('aria-pressed', String(+b.dataset.size === size));
  E.dock.querySelector('[data-act="undo"]').disabled = !undoStack.length;
  E.dock.querySelector('[data-act="redo"]').disabled = !redoStack.length;
  E.dock.querySelector('[data-act="delete"]').disabled = selectedId == null;
  E.dock.querySelector('[data-act="reset"]').disabled = !doc.annos.length && !doc.crop;
  document.body.dataset.tool = tool;
}

// =====================================================================
// geometry & layout
// =====================================================================

const full = () => ({ x: 0, y: 0, w: geo.W, h: geo.H });
const outRect = () => doc.crop || full();
const viewRect = () => (tool === 'crop' ? full() : outRect());
const outK = () => (hq ? 1 : 1 / geo.scale);

function fitZ(v) {
  const availW = Math.max(160, E.stage.clientWidth - PAD.side * 2);
  const availH = Math.max(160, E.stage.clientHeight - PAD.top - PAD.bottom);
  let zz = Math.min(availW / v.w, 1 / geo.scale);
  if (v.h / v.w < 1.6) zz = Math.min(zz, availH / v.h);
  return zz;
}

function layout() {
  const v = viewRect();
  if (zoomMode === 'fit') {
    z = fitZ(v);
    zoomPct = z * geo.scale * 100;
  } else {
    z = zoomPct / 100 / geo.scale;
  }

  E.sheet.style.width = `${R(v.w * z)}px`;
  E.sheet.style.height = `${R(v.h * z)}px`;
  E.content.style.left = `${-R(v.x * z)}px`;
  E.content.style.top = `${-R(v.y * z)}px`;
  E.content.style.width = `${R(geo.W * z)}px`;
  E.content.style.height = `${R(geo.H * z)}px`;

  const tw = `${R(geo.W * z)}px`;
  for (const t of tiles) {
    const top = R(t.f.y * z);
    const bottom = R((t.f.y + geo.sh) * z);
    t.tile.style.top = `${top}px`;
    t.tile.style.height = `${bottom - top}px`;
    t.tile.style.width = tw;
    t.img.style.left = `${-geo.sx * z}px`;
    t.img.style.top = `${-geo.sy * z}px`;
    t.img.style.width = `${geo.fw * z}px`;
    t.img.style.height = `${geo.fh * z}px`;
  }
  for (const svg of [E.hl, E.an]) {
    svg.setAttribute('width', R(geo.W * z));
    svg.setAttribute('height', R(geo.H * z));
  }
  positionMosaics();
  positionText();
  if (tool === 'crop') renderCropUi();
  renderAnnos();
  E.zoomLabel.textContent = zoomMode === 'fit' ? `맞춤 ${R(zoomPct)}%` : `${R(zoomPct)}%`;
  renderMeta();
}

function clientToImg(cx, cy) {
  const r = E.content.getBoundingClientRect();
  return { x: (cx - r.left) / z, y: (cy - r.top) / z };
}

function setZoom(pct, cx, cy) {
  const sr = E.stage.getBoundingClientRect();
  if (cx == null) {
    cx = sr.left + sr.width / 2;
    cy = sr.top + Math.min(sr.height, E.sheet.getBoundingClientRect().bottom - sr.top) / 2;
  }
  const anchor = clientToImg(cx, cy);
  if (pct === 'fit') zoomMode = 'fit';
  else {
    zoomMode = 'manual';
    zoomPct = clamp(pct, 5, 400);
  }
  layout();
  const r = E.content.getBoundingClientRect();
  E.stage.scrollLeft += r.left + anchor.x * z - cx;
  E.stage.scrollTop += r.top + anchor.y * z - cy;
}

function zoomStep(dir) {
  const cur = zoomPct;
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > cur + 0.5) : [...ZOOM_STEPS].reverse().find((s) => s < cur - 0.5);
  if (next) setZoom(next);
}

// =====================================================================
// annotations
// =====================================================================

const findAnno = (id) => doc.annos.find((a) => a.id === id);
const selected = () => (selectedId == null ? null : findAnno(selectedId));

function renderAnnos() {
  if (!geo) return;
  const k = geo.scale;
  const list = doc.annos.filter((a) => !(textEdit && a.id === textEdit.id));
  const all = draft ? [...list, draft] : list;
  E.hl.innerHTML = all.filter((a) => a.type === 'hl').map((a) => annoSVG(a, k, z)).join('');
  let html = all.filter((a) => a.type !== 'hl').map((a) => annoSVG(a, k, z)).join('');
  if (tool === 'select') html += list.map((a) => hitSVG(a, k)).join('');
  const sel = selected();
  if (sel && tool === 'select') html += selectionSVG(sel, k, z);
  E.an.innerHTML = html;
}

function snapshot() {
  return JSON.stringify({ annos: doc.annos, crop: doc.crop });
}

function commit() {
  const now = snapshot();
  if (now === saved) return;
  undoStack.push(saved);
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
  saved = now;
  changed();
}

function restoreSnapshot(s) {
  const o = JSON.parse(s);
  doc.annos = o.annos;
  doc.crop = o.crop;
  selectedId = null;
  if (tool === 'crop') leaveCrop();
  layout();
  syncMosaics();
  changed();
}

function undo() {
  if (drag || textEdit || !undoStack.length) return;
  redoStack.push(saved);
  saved = undoStack.pop();
  restoreSnapshot(saved);
}

function redo() {
  if (drag || textEdit || !redoStack.length) return;
  undoStack.push(saved);
  saved = redoStack.pop();
  restoreSnapshot(saved);
}

function changed() {
  updateDockState();
  renderMeta();
  scheduleSave();
}

function deleteSelected() {
  if (selectedId == null) return;
  doc.annos = doc.annos.filter((a) => a.id !== selectedId);
  selectedId = null;
  commit();
  syncMosaics();
  renderAnnos();
}

function resetAll() {
  if (!doc.annos.length && !doc.crop) return;
  if (tool === 'crop') leaveCrop();
  doc.annos = [];
  doc.crop = null;
  selectedId = null;
  commit();
  layout();
  syncMosaics();
  toast(`편집을 모두 지웠어요 · ${MOD}Z로 되돌릴 수 있어요`);
}

function setColor(c) {
  color = c;
  const a = selected();
  if (a && a.type !== 'mosaic' && a.color !== c) {
    a.color = c;
    commit();
    renderAnnos();
  }
  if (textEdit) {
    textEdit.color = c;
    styleText();
  }
  updateDockState();
}

function setSize(s) {
  size = clamp(s, 0, 2);
  const a = selected();
  if (a && a.s !== size) {
    a.s = size;
    commit();
    renderAnnos();
    if (a.type === 'mosaic') syncMosaics();
  }
  if (textEdit) {
    textEdit.s = size;
    styleText();
  }
  updateDockState();
}

function setTool(t) {
  if (textEdit) commitText();
  if (drag) cancelDrag();
  const prev = tool;
  if (prev === 'crop' && t !== 'crop') leaveCrop(true);
  tool = t;
  if (t !== 'select') selectedId = null;
  if (t === 'crop') {
    cropDraft = { ...outRect() };
    E.cropUi.hidden = false;
    E.cropbar.hidden = false;
    layout();
    E.stage.scrollTop = Math.max(0, cropDraft.y * z - 40);
  } else if (prev === 'crop') {
    layout();
  }
  updateDockState();
  renderAnnos();
}

// =====================================================================
// mosaic patches (pixelated copies of the base image, kept in an HTML canvas layer)
// =====================================================================

const patches = new Map(); // anno id → { key, el, ready }
const mosaicKey = (a) => `${R(a.x)},${R(a.y)},${R(a.w)},${R(a.h)},${a.s}`;

function syncMosaics() {
  const live = new Set();
  for (const a of doc.annos) {
    if (a.type !== 'mosaic') continue;
    live.add(a.id);
    const key = mosaicKey(a);
    let entry = patches.get(a.id);
    if (!entry) {
      entry = { key: null, el: null, ready: false };
      patches.set(a.id, entry);
    }
    if (entry.key !== key) {
      entry.key = key;
      entry.ready = false;
      const snap = { ...a };
      serial(() => makePatch(snap)).then((cv) => {
        if (entry.key !== key) return;
        installPatch(entry, cv);
        positionMosaics();
      });
    }
  }
  for (const [id, entry] of patches) {
    if (!live.has(id)) {
      entry.el?.remove();
      patches.delete(id);
    }
  }
  positionMosaics();
}

async function makePatch(a) {
  const block = SIZE.mosaic[a.s] * geo.scale;
  return renderUnsafe({ x: a.x, y: a.y, w: a.w, h: a.h }, 1 / block, { annos: false });
}

function installPatch(entry, cv) {
  if (!entry.el) {
    entry.el = document.createElement('canvas');
    E.mosaics.append(entry.el);
  }
  entry.el.width = cv.width;
  entry.el.height = cv.height;
  entry.el.getContext('2d').drawImage(cv, 0, 0);
  entry.ready = true;
}

function positionMosaics() {
  for (const a of doc.annos) {
    if (a.type !== 'mosaic') continue;
    const el = patches.get(a.id)?.el;
    if (!el) continue;
    el.style.left = `${a.x * z}px`;
    el.style.top = `${a.y * z}px`;
    el.style.width = `${a.w * z}px`;
    el.style.height = `${a.h * z}px`;
  }
}

// =====================================================================
// rendering to canvas (export, thumbnails, mosaic patches)
// =====================================================================

let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

const bitmaps = new Map(); // frame index → Promise<ImageBitmap>, small LRU
function frameBitmap(i) {
  if (bitmaps.has(i)) {
    const p = bitmaps.get(i);
    bitmaps.delete(i);
    bitmaps.set(i, p);
    return p;
  }
  const p = createImageBitmap(blobs[i]);
  bitmaps.set(i, p);
  while (bitmaps.size > 6) {
    const [oldKey, old] = bitmaps.entries().next().value;
    bitmaps.delete(oldKey);
    old.then((b) => b.close()).catch(() => {});
  }
  return p;
}

const renderRegion = (r, k, opts) => serial(() => renderUnsafe(r, k, opts));

// Must only run inside serial(): bitmaps may be evicted between renders.
async function renderUnsafe(r, k, { bg = null, annos = true } = {}) {
  const cw = Math.max(1, R(r.w * k));
  const ch = Math.max(1, R(r.h * k));
  const cv = new OffscreenCanvas(cw, ch);
  const ctx = cv.getContext('2d');
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cw, ch);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // base frames are snapped to whole output pixels so neighbouring frames never leave seams
  const dx = R(-r.x * k);
  const dw = R(geo.W * k);
  for (let i = 0; i < geo.frames.length; i++) {
    const f = geo.frames[i];
    if (f.y + geo.sh <= r.y || f.y >= r.y + r.h) continue;
    const top = R((f.y - r.y) * k);
    const bottom = R((f.y + geo.sh - r.y) * k);
    if (bottom <= top) continue;
    const bmp = await frameBitmap(i);
    ctx.drawImage(bmp, geo.sx, geo.sy, geo.W, geo.sh, dx, top, dw, bottom - top);
  }
  if (annos) {
    ctx.setTransform(k, 0, 0, k, -r.x * k, -r.y * k);
    for (const a of doc.annos) {
      if (a.type !== 'mosaic') continue;
      let entry = patches.get(a.id);
      if (!entry || !entry.ready || entry.key !== mosaicKey(a)) {
        const cvp = await makePatch(a);
        entry = entry || { key: null, el: null, ready: false };
        entry.key = mosaicKey(a);
        patches.set(a.id, entry);
        installPatch(entry, cvp);
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(entry.el, a.x, a.y, a.w, a.h);
      ctx.imageSmoothingEnabled = true;
    }
    for (const a of doc.annos) if (a.type === 'hl') drawAnno(ctx, a, geo.scale);
    for (const a of doc.annos) if (a.type !== 'hl' && a.type !== 'mosaic') drawAnno(ctx, a, geo.scale);
  }
  return cv;
}

// =====================================================================
// pointer interaction
// =====================================================================

function bindEvents() {
  E.dock.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.tool) setTool(b.dataset.tool);
    else if (b.dataset.color) setColor(b.dataset.color);
    else if (b.dataset.size) setSize(+b.dataset.size);
    else if (b.dataset.act === 'undo') undo();
    else if (b.dataset.act === 'redo') redo();
    else if (b.dataset.act === 'delete') deleteSelected();
    else if (b.dataset.act === 'reset') resetAll();
  });

  E.sheet.addEventListener('pointerdown', onSheetDown);
  E.sheet.addEventListener('mousedown', (e) => {
    if (e.target !== E.text) e.preventDefault(); // no focus theft / text selection while drawing
  });
  E.stage.addEventListener('pointerdown', onPanDown, true);
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceHeld = false;
      document.body.classList.remove('pan-ready');
    }
  });
  E.sheet.addEventListener('dblclick', onDblClick);
  E.cropUi.addEventListener('pointerdown', onCropDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);

  E.text.addEventListener('input', styleText);
  E.text.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      commitText();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelText();
    }
  });
  E.text.addEventListener('blur', () => commitText());

  $('#crop-apply').addEventListener('click', applyCrop);
  $('#crop-cancel').addEventListener('click', () => setTool('select'));
  $('#crop-all').addEventListener('click', () => {
    cropDraft = full();
    renderCropUi();
  });
  $('#crop-visible').addEventListener('click', cropToVisible);

  $('#zoom-in').addEventListener('click', () => zoomStep(1));
  $('#zoom-out').addEventListener('click', () => zoomStep(-1));
  E.zoomLabel.addEventListener('click', () => setZoom(zoomMode === 'fit' ? 100 : 'fit'));
  E.stage.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(zoomPct * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    },
    { passive: false }
  );
  window.addEventListener('resize', () => {
    if (zoomMode === 'fit') layout();
  });

  E.quality.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hq = b.dataset.q === 'hq';
    for (const x of E.quality.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    renderMeta();
  });

  $('#act-png').addEventListener('click', () => exportImage('png'));
  $('#act-jpg').addEventListener('click', () => exportImage('jpeg'));
  $('#act-pdf').addEventListener('click', exportPdf);
  $('#act-copy').addEventListener('click', copyImage);

  document.addEventListener('keydown', onKey);
}

function startDrag(e, d) {
  drag = d;
  lastPointer = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
  try {
    e.currentTarget?.setPointerCapture?.(e.pointerId);
  } catch (_) {
    /* ignore */
  }
  cancelAnimationFrame(autoRaf);
  autoRaf = requestAnimationFrame(autoScroll);
}

function onSheetDown(e) {
  if (e.button !== 0 || tool === 'crop' || !geo) return;
  if (textEdit) {
    if (e.target === E.text) return;
    e.preventDefault();
    commitText();
    return;
  }
  const p = clientToImg(e.clientX, e.clientY);
  const base = { id: nextId, color, s: size };

  switch (tool) {
    case 'select': {
      const hit = e.target.closest?.('[data-id]');
      if (hit) {
        selectedId = +hit.dataset.id;
        const a = selected();
        if (a) {
          color = a.type === 'mosaic' ? color : a.color;
          size = a.s;
        }
        startDrag(e, { kind: 'move', last: p, moved: false });
      } else {
        selectedId = null;
      }
      updateDockState();
      renderAnnos();
      e.preventDefault();
      return;
    }
    case 'pen':
    case 'hl':
      nextId++;
      draft = { ...base, type: tool, pts: [[p.x, p.y]] };
      break;
    case 'rect':
    case 'ellipse':
    case 'mosaic':
      nextId++;
      draft = { ...base, type: tool, x: p.x, y: p.y, w: 0, h: 0 };
      if (tool === 'mosaic') draft.draft = true;
      break;
    case 'arrow':
      nextId++;
      draft = { ...base, type: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      break;
    case 'text': {
      const hitText = [...doc.annos].reverse().find((a) => {
        if (a.type !== 'text') return false;
        const b = annoBBox(a, geo.scale);
        return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
      });
      e.preventDefault();
      openText(p, hitText);
      return;
    }
    case 'num': {
      const n = doc.annos.filter((a) => a.type === 'num').reduce((m, a) => Math.max(m, a.n), 0) + 1;
      nextId++;
      doc.annos.push({ ...base, type: 'num', x: p.x, y: p.y, n });
      commit();
      renderAnnos();
      e.preventDefault();
      return;
    }
    default:
      return;
  }
  startDrag(e, { kind: 'draw', start: p });
  e.preventDefault();
  renderAnnos();
}

function onDblClick(e) {
  if (tool !== 'select') return;
  const hit = e.target.closest?.('[data-id]');
  const a = hit && findAnno(+hit.dataset.id);
  if (a?.type === 'text') openText(null, a);
}

function onPanDown(e) {
  if (!(spaceHeld || e.button === 1)) return;
  e.preventDefault();
  e.stopPropagation();
  pan = { x: e.clientX, y: e.clientY, l: E.stage.scrollLeft, t: E.stage.scrollTop };
  document.body.classList.add('panning');
}

function onMove(e) {
  if (pan) {
    E.stage.scrollLeft = pan.l - (e.clientX - pan.x);
    E.stage.scrollTop = pan.t - (e.clientY - pan.y);
    return;
  }
  if (!drag) return;
  lastPointer = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
  update();
}

function update() {
  if (!drag || !lastPointer) return;
  const p = clientToImg(lastPointer.clientX, lastPointer.clientY);
  const k = geo.scale;
  const shift = lastPointer.shiftKey;

  if (drag.kind === 'move') {
    const a = selected();
    if (!a) return;
    const dx = p.x - drag.last.x;
    const dy = p.y - drag.last.y;
    if (!dx && !dy) return;
    moveAnno(a, dx, dy);
    drag.last = p;
    drag.moved = true;
    if (a.type === 'mosaic') positionMosaics();
    renderAnnos();
    return;
  }

  if (drag.kind === 'draw' && draft) {
    const s = drag.start;
    if (draft.type === 'pen' || draft.type === 'hl') {
      if (shift) {
        draft.pts = [draft.pts[0], [p.x, p.y]];
      } else {
        const last = draft.pts[draft.pts.length - 1];
        if (Math.hypot(p.x - last[0], p.y - last[1]) > 1.5 * k) draft.pts.push([p.x, p.y]);
      }
    } else if (draft.type === 'arrow') {
      let x2 = p.x;
      let y2 = p.y;
      if (shift) {
        const ang = Math.round(Math.atan2(y2 - s.y, x2 - s.x) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(x2 - s.x, y2 - s.y);
        x2 = s.x + Math.cos(ang) * len;
        y2 = s.y + Math.sin(ang) * len;
      }
      draft.x2 = x2;
      draft.y2 = y2;
    } else {
      let dx = p.x - s.x;
      let dy = p.y - s.y;
      if (shift) {
        const m = Math.max(Math.abs(dx), Math.abs(dy));
        dx = Math.sign(dx || 1) * m;
        dy = Math.sign(dy || 1) * m;
      }
      draft.x = Math.min(s.x, s.x + dx);
      draft.y = Math.min(s.y, s.y + dy);
      draft.w = Math.abs(dx);
      draft.h = Math.abs(dy);
    }
    renderAnnos();
    return;
  }

  if (drag.kind.startsWith('crop')) updateCrop(p, shift);
}

function onUp() {
  if (pan) {
    pan = null;
    document.body.classList.remove('panning');
    return;
  }
  if (!drag) return;
  cancelAnimationFrame(autoRaf);
  const d = drag;
  drag = null;
  const k = geo.scale;

  if (d.kind === 'move') {
    if (d.moved) {
      commit();
      if (selected()?.type === 'mosaic') syncMosaics();
    }
  } else if (d.kind === 'draw' && draft) {
    const a = draft;
    draft = null;
    let ok = false;
    if (a.type === 'pen' || a.type === 'hl') ok = a.pts.length >= 2;
    else if (a.type === 'arrow') ok = Math.hypot(a.x2 - a.x1, a.y2 - a.y1) >= 8 * k;
    else ok = a.w >= 4 * k && a.h >= 4 * k;
    if (ok && a.type === 'mosaic') {
      delete a.draft;
      const x0 = clamp(a.x, 0, geo.W);
      const y0 = clamp(a.y, 0, geo.H);
      a.w = clamp(a.x + a.w, 0, geo.W) - x0;
      a.h = clamp(a.y + a.h, 0, geo.H) - y0;
      a.x = x0;
      a.y = y0;
      ok = a.w >= 2 && a.h >= 2;
    }
    if (ok) {
      if (a.pts) a.pts = a.pts.map(([x, y]) => [R(x * 10) / 10, R(y * 10) / 10]);
      doc.annos.push(a);
      commit();
      if (a.type === 'mosaic') syncMosaics();
    }
    renderAnnos();
  } else if (d.kind.startsWith('crop')) {
    renderCropUi();
  }
}

function cancelDrag() {
  cancelAnimationFrame(autoRaf);
  drag = null;
  draft = null;
  renderAnnos();
}

// Scroll the stage while dragging near its edges (long pages!).
function autoScroll() {
  if (!drag || !lastPointer) return;
  const r = E.stage.getBoundingClientRect();
  const edge = 48;
  let vy = 0;
  let vx = 0;
  const { clientX: x, clientY: y } = lastPointer;
  if (y > r.bottom - edge) vy = Math.min(1, (y - (r.bottom - edge)) / edge) * 26;
  else if (y < r.top + edge) vy = -Math.min(1, (r.top + edge - y) / edge) * 26;
  if (x > r.right - edge) vx = Math.min(1, (x - (r.right - edge)) / edge) * 26;
  else if (x < r.left + edge) vx = -Math.min(1, (r.left + edge - x) / edge) * 26;
  if (vx || vy) {
    const bt = E.stage.scrollTop;
    const bl = E.stage.scrollLeft;
    E.stage.scrollTop += vy;
    E.stage.scrollLeft += vx;
    if (E.stage.scrollTop !== bt || E.stage.scrollLeft !== bl) update();
  }
  autoRaf = requestAnimationFrame(autoScroll);
}

// =====================================================================
// text
// =====================================================================

function openText(p, existing) {
  const k = geo.scale;
  if (existing) {
    textEdit = { id: existing.id, x: existing.x, y: existing.y, color: existing.color, s: existing.s, orig: existing.text };
    color = existing.color;
    size = existing.s;
    E.text.value = existing.text;
  } else {
    const lh = SIZE.text[size] * k * 1.3;
    textEdit = { id: null, x: p.x, y: p.y - lh / 2, color, s: size, orig: '' };
    E.text.value = '';
  }
  selectedId = null;
  E.text.hidden = false;
  styleText();
  renderAnnos();
  updateDockState();
  E.text.focus({ preventScroll: true });
  E.text.select();
}

function styleText() {
  if (!textEdit) return;
  const L = textLayout({ s: textEdit.s, text: E.text.value || ' ' }, geo.scale);
  const fs = L.fs * z;
  const halo = haloFor(textEdit.color);
  Object.assign(E.text.style, {
    font: `700 ${fs}px/${1.3} ${FONT}`,
    color: textEdit.color,
    textShadow: `0 0 ${Math.max(1, fs * 0.09)}px ${halo}, 0 0 ${Math.max(1, fs * 0.09)}px ${halo}, 0 0 1px ${halo}`,
    width: `${Math.ceil((L.width + L.fs * 0.6) * z)}px`,
    height: `${Math.ceil(L.height * z)}px`,
  });
  positionText();
}

function positionText() {
  if (!textEdit) return;
  E.text.style.left = `${textEdit.x * z}px`;
  E.text.style.top = `${textEdit.y * z}px`;
}

function commitText() {
  if (!textEdit) return;
  const te = textEdit;
  textEdit = null;
  const value = E.text.value.replace(/\s+$/, '');
  E.text.hidden = true;
  E.text.blur();
  if (te.id != null) {
    const a = findAnno(te.id);
    if (a) {
      if (!value) doc.annos = doc.annos.filter((x) => x.id !== te.id);
      else Object.assign(a, { text: value, color: te.color, s: te.s });
    }
  } else if (value) {
    doc.annos.push({ id: nextId++, type: 'text', color: te.color, s: te.s, x: te.x, y: te.y, text: value });
  }
  commit();
  renderAnnos();
}

function cancelText() {
  if (!textEdit) return;
  textEdit = null;
  E.text.hidden = true;
  E.text.blur();
  renderAnnos();
}

// =====================================================================
// crop
// =====================================================================

const MIN_CROP = 16;

function onCropDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  const p = clientToImg(e.clientX, e.clientY);
  const h = e.target.dataset?.h;
  if (h) startDrag(e, { kind: 'crop-resize', h, start: p, orig: { ...cropDraft } });
  else if (e.target.closest('#crop-box')) startDrag(e, { kind: 'crop-move', start: p, orig: { ...cropDraft } });
  else {
    startDrag(e, { kind: 'crop-new', start: { x: clamp(p.x, 0, geo.W), y: clamp(p.y, 0, geo.H) } });
    cropDraft = { x: drag.start.x, y: drag.start.y, w: 1, h: 1 };
  }
}

function updateCrop(p, shift) {
  const W = geo.W;
  const H = geo.H;
  const d = drag;
  if (d.kind === 'crop-move') {
    const o = d.orig;
    cropDraft = { ...o, x: clamp(o.x + p.x - d.start.x, 0, W - o.w), y: clamp(o.y + p.y - d.start.y, 0, H - o.h) };
  } else if (d.kind === 'crop-new') {
    const x = clamp(p.x, 0, W);
    const y = clamp(p.y, 0, H);
    cropDraft = {
      x: Math.min(d.start.x, x),
      y: Math.min(d.start.y, y),
      w: Math.abs(x - d.start.x),
      h: Math.abs(y - d.start.y),
    };
  } else {
    const o = d.orig;
    let x0 = o.x;
    let y0 = o.y;
    let x1 = o.x + o.w;
    let y1 = o.y + o.h;
    const h = d.h;
    if (h.includes('w')) x0 = clamp(p.x, 0, x1 - MIN_CROP);
    if (h.includes('e')) x1 = clamp(p.x, x0 + MIN_CROP, W);
    if (h.includes('n')) y0 = clamp(p.y, 0, y1 - MIN_CROP);
    if (h.includes('s')) y1 = clamp(p.y, y0 + MIN_CROP, H);
    if (shift && h.length === 2) {
      const ratio = o.w / o.h;
      const w = x1 - x0;
      const hh = w / ratio;
      if (h.includes('n')) y0 = Math.max(0, y1 - hh);
      else y1 = Math.min(H, y0 + hh);
    }
    cropDraft = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  renderCropUi();
}

function renderCropUi() {
  if (!cropDraft) return;
  const c = cropDraft;
  const L = c.x * z;
  const T = c.y * z;
  const Wd = c.w * z;
  const Hd = c.h * z;
  const SW = geo.W * z;
  const SH = geo.H * z;
  const set = (el, l, t, w, h) => {
    el.style.left = `${l}px`;
    el.style.top = `${t}px`;
    el.style.width = `${Math.max(0, w)}px`;
    el.style.height = `${Math.max(0, h)}px`;
  };
  const dims = E.cropUi.querySelectorAll('.crop-dim');
  set(dims[0], 0, 0, SW, T);
  set(dims[1], 0, T + Hd, SW, SH - T - Hd);
  set(dims[2], 0, T, L, Hd);
  set(dims[3], L + Wd, T, SW - L - Wd, Hd);
  set(E.cropBox, L, T, Wd, Hd);
  E.cropSize.textContent = `${R(c.w * outK()).toLocaleString()} × ${R(c.h * outK()).toLocaleString()}`;
}

function cropToVisible() {
  const sr = E.stage.getBoundingClientRect();
  const a = clientToImg(sr.left, sr.top);
  const b = clientToImg(sr.right, sr.bottom);
  const x0 = clamp(a.x, 0, geo.W);
  const y0 = clamp(a.y, 0, geo.H);
  const x1 = clamp(b.x, 0, geo.W);
  const y1 = clamp(b.y, 0, geo.H);
  if (x1 - x0 < MIN_CROP || y1 - y0 < MIN_CROP) return;
  cropDraft = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  renderCropUi();
}

function applyCrop() {
  const c = cropDraft;
  const x = clamp(R(c.x), 0, geo.W - 1);
  const y = clamp(R(c.y), 0, geo.H - 1);
  const w = clamp(R(c.w), 1, geo.W - x);
  const h = clamp(R(c.h), 1, geo.H - y);
  const isFull = x === 0 && y === 0 && w === geo.W && h === geo.H;
  doc.crop = isFull ? null : { x, y, w, h };
  setTool('select');
  commit();
  E.stage.scrollTop = 0;
  toast(isFull ? '전체 영역을 사용해요' : '잘라냈어요', 'ok');
}

function leaveCrop(silent) {
  cropDraft = null;
  E.cropUi.hidden = true;
  E.cropbar.hidden = true;
  if (!silent) tool = 'select';
}

// =====================================================================
// keyboard
// =====================================================================

function onKey(e) {
  if (!geo) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (e.code === 'Space' && !mod) {
    e.preventDefault(); // space = hold to pan (instead of jumping the page)
    if (!spaceHeld) {
      spaceHeld = true;
      document.body.classList.add('pan-ready');
    }
    return;
  }

  if (mod) {
    if (key === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (key === 'y') {
      e.preventDefault();
      redo();
    } else if (key === 's') {
      e.preventDefault();
      exportImage(e.shiftKey ? 'jpeg' : 'png');
    } else if (key === 'c' && !window.getSelection()?.toString()) {
      e.preventDefault();
      copyImage();
    } else if (key === '=' || key === '+') {
      e.preventDefault();
      zoomStep(1);
    } else if (key === '-') {
      e.preventDefault();
      zoomStep(-1);
    } else if (key === '0') {
      e.preventDefault();
      setZoom('fit');
    }
    return;
  }

  if (tool === 'crop') {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyCrop();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setTool('select');
      return;
    }
  }

  if (e.key === 'Escape') {
    if (drag) cancelDrag();
    else if (selectedId != null) {
      selectedId = null;
      updateDockState();
      renderAnnos();
    } else if (tool !== 'select') setTool('select');
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId != null) {
    e.preventDefault();
    deleteSelected();
    return;
  }
  if (selectedId != null && e.key.startsWith('Arrow')) {
    const a = selected();
    const step = (e.shiftKey ? 10 : 1) * geo.scale;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    e.preventDefault();
    moveAnno(a, dx, dy);
    commit();
    if (a.type === 'mosaic') syncMosaics();
    renderAnnos();
    return;
  }
  if (e.key === '[') return setSize(size - 1);
  if (e.key === ']') return setSize(size + 1);
  if (/^[1-8]$/.test(e.key)) return setColor(COLORS[+e.key - 1]);
  const t = TOOLS.find((x) => x !== '|' && x.key.toLowerCase() === key);
  if (t) setTool(t.id);
}

// =====================================================================
// export
// =====================================================================

function baseName() {
  const d = new Date(rec.createdAt);
  const p = (n) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const t = (rec.title || host(rec.url) || '캡처')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${t}_${ts}`;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

let exporting = false;
async function busyTask(label, fn) {
  if (exporting) return;
  if (textEdit) commitText();
  exporting = true;
  const btns = document.querySelectorAll('.tb-right .btn');
  btns.forEach((b) => (b.disabled = true));
  const t = toast(label, 'busy', 0);
  try {
    await fn();
  } catch (err) {
    console.error(err);
    toast(`문제가 생겼어요: ${err.message || err}`, 'err');
  } finally {
    dismiss(t);
    btns.forEach((b) => (b.disabled = false));
    exporting = false;
  }
}

async function renderParts(type) {
  const r = outRect();
  const k = outK();
  const ow = r.w * k;
  const maxH = Math.max(1, Math.min(MAX_SIDE, Math.floor(MAX_AREA / ow)));
  const n = Math.ceil((r.h * k) / maxH);
  const ph = Math.ceil(r.h / n);
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = r.y + i * ph;
    const h = Math.min(ph, r.y + r.h - y);
    const cv = await renderRegion({ x: r.x, y, w: r.w, h }, k, { bg: type === 'jpeg' ? '#FFFFFF' : null });
    out.push(await cv.convertToBlob({ type: `image/${type}`, quality: 0.92 }));
  }
  return out;
}

function exportImage(type) {
  const label = type === 'jpeg' ? 'JPG' : 'PNG';
  return busyTask(`${label} 만드는 중…`, async () => {
    const parts = await renderParts(type);
    const ext = type === 'jpeg' ? 'jpg' : 'png';
    parts.forEach((b, i) => download(b, `${baseName()}${parts.length > 1 ? `_${i + 1}of${parts.length}` : ''}.${ext}`));
    const mb = parts.reduce((s, b) => s + b.size, 0) / 1048576;
    toast(
      parts.length > 1
        ? `너무 길어서 ${parts.length}장으로 나눠 ${label}로 저장했어요`
        : `${label}로 저장했어요 · ${mb < 1 ? `${R(mb * 1024)}KB` : `${mb.toFixed(1)}MB`}`,
      'ok'
    );
  });
}

function exportPdf() {
  return busyTask('PDF 만드는 중…', async () => {
    const r = outRect();
    const PW = 595.28; // A4 in pt
    const PH = 841.89;
    const k = Math.min(outK(), 1800 / r.w);
    const single = r.h <= r.w * (PH / PW) * 1.02;
    const sliceH = single ? r.h : r.w * (PH / PW);
    const pages = [];
    for (let y = 0; y < r.h - 0.5; y += sliceH) {
      const h = Math.min(sliceH, r.h - y);
      const cv = await renderRegion({ x: r.x, y: r.y + y, w: r.w, h }, k, { bg: '#FFFFFF' });
      const jpeg = new Uint8Array(await (await cv.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
      const drawH = (PW * h) / r.w;
      pages.push({ jpeg, w: cv.width, h: cv.height, pw: PW, ph: single ? drawH : PH, drawH });
    }
    const pdf = buildPdf(pages, { title: rec.title || host(rec.url) || '캡처' });
    download(pdf, `${baseName()}.pdf`);
    toast(`PDF로 저장했어요 · ${pages.length}쪽`, 'ok');
  });
}

function copyImage() {
  if (exporting) return;
  if (textEdit) commitText();
  const r = outRect();
  const k0 = outK();
  const k = k0 * Math.min(1, MAX_SIDE / (r.h * k0), Math.sqrt(MAX_AREA / (r.w * r.h * k0 * k0)));
  const t = toast('복사하는 중…', 'busy', 0);
  const blob = renderRegion(r, k).then((cv) => cv.convertToBlob({ type: 'image/png' }));
  navigator.clipboard
    .write([new ClipboardItem({ 'image/png': blob })])
    .then(() => toast(k < k0 ? '길어서 살짝 줄여 클립보드에 복사했어요' : '클립보드에 복사했어요', 'ok'))
    .catch((err) => toast(`복사하지 못했어요: ${err.message || err}`, 'err'))
    .finally(() => dismiss(t));
}

// =====================================================================
// persistence of edits (+ refreshed thumbnail for the popup)
// =====================================================================

let saveTimer = 0;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveEdits, 900);
}

async function saveEdits() {
  const edits = { annos: doc.annos, crop: doc.crop };
  let thumb = null;
  try {
    const r = outRect();
    const th = Math.min(r.h, r.w * 0.75);
    const cv = await renderRegion({ x: r.x, y: r.y, w: r.w, h: th }, 480 / r.w);
    thumb = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch (_) {
    /* keep the old thumbnail */
  }
  await updateCapture(captureId, thumb ? { edits, thumb } : { edits });
}

// =====================================================================
// toasts
// =====================================================================

const ICON_OK =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_ERR =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round"><path d="M12 7v6M12 17h.01"/></svg>';

function toast(text, kind = '', ms = 2600) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const lead =
    kind === 'busy' ? '<span class="spin"></span>' : kind === 'ok' ? `<span class="ic">${ICON_OK}</span>` : kind === 'err' ? `<span class="ic">${ICON_ERR}</span>` : '';
  el.innerHTML = lead;
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  E.toasts.append(el);
  while (E.toasts.children.length > 3) E.toasts.firstChild.remove();
  if (ms) setTimeout(() => dismiss(el), ms);
  return el;
}

function dismiss(el) {
  if (!el?.isConnected) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 250);
}

// test hook (harmless in production): lets automated checks drive the editor
window.__hanjangEditor = { doc, renderParts, exportPdf, setTool, layout, get geo() { return geo; } };
