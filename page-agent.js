// Injected into the page (isolated world) for the duration of a full-page capture.
// The service worker drives it: prepare() → scrollTo(y, phase) × N → restore().
(() => {
  if (window.__hanjang) {
    try { window.__hanjang.restore(); } catch (_) { /* stale agent */ }
  }

  const touched = new Map(); // element → { prop: [value, priority] } (original inline styles)
  const fixed = new Map(); // element → 'top' | 'bottom' | 'keep'
  let style = null;
  let target = null; // inner scroll container, or null for the window
  let origX = 0;
  let origY = 0;
  let origTargetTop = 0;
  let stopKey = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () =>
    new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => { done = true; resolve(); }, 120);
      requestAnimationFrame(() => { if (!done) { clearTimeout(t); resolve(); } });
    });

  function setImp(el, prop, value) {
    let saved = touched.get(el);
    if (!saved) touched.set(el, (saved = {}));
    if (!(prop in saved)) saved[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
    el.style.setProperty(prop, value, 'important');
  }

  function resetProp(el, prop) {
    const saved = touched.get(el);
    if (!saved || !(prop in saved)) return;
    const [value, priority] = saved[prop];
    if (value) el.style.setProperty(prop, value, priority);
    else el.style.removeProperty(prop);
    delete saved[prop];
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      stopKey = true;
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function rootScrollable(root) {
    if (root.scrollHeight - root.clientHeight < 2) return false;
    const y0 = window.scrollY;
    if (y0 > 0) return true;
    window.scrollTo({ top: 1, behavior: 'instant' });
    const ok = window.scrollY > 0;
    window.scrollTo({ top: y0, behavior: 'instant' });
    return ok;
  }

  // Apps like Notion/Gmail scroll an inner element instead of the window: pick the biggest one.
  function findContainer() {
    const vw = innerWidth;
    const vh = innerHeight;
    let best = null;
    let bestArea = 0;
    const all = document.body ? [document.body, ...document.body.getElementsByTagName('*')] : [];
    for (const el of all) {
      if (el.scrollHeight - el.clientHeight < 24 || el.clientHeight < 120 || el.clientWidth < 160) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll' && oy !== 'overlay') continue;
      const r = el.getBoundingClientRect();
      const w = Math.min(r.right, vw) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
      if (w <= 0 || h <= 0) continue;
      if (w * h > bestArea) { best = el; bestArea = w * h; }
    }
    return bestArea >= vw * vh * 0.2 ? best : null;
  }

  // Sticky → relative (same layout, no longer follows the scroll).
  // Fixed → remembered with an anchor so headers show once at the top and bottom bars once at the bottom.
  function scan() {
    const vw = innerWidth;
    const vh = innerHeight;
    const all = document.body ? document.body.getElementsByTagName('*') : [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (fixed.has(el)) continue;
      const pos = getComputedStyle(el).position;
      if (pos === 'sticky' || pos === '-webkit-sticky') {
        setImp(el, 'position', 'relative');
        for (const p of ['top', 'bottom', 'left', 'right']) setImp(el, p, 'auto');
      } else if (pos === 'fixed') {
        if (target && el.contains(target)) { fixed.set(el, 'keep'); continue; }
        const r = el.getBoundingClientRect();
        if (r.width >= vw * 0.9 && r.height >= vh * 0.9) { fixed.set(el, 'keep'); continue; }
        fixed.set(el, r.top >= vh * 0.5 ? 'bottom' : 'top');
      }
    }
  }

  function applyPhase(phase) {
    for (const [el, anchor] of fixed) {
      if (anchor === 'keep') continue;
      const show =
        phase === 'only' || (phase === 'first' && anchor === 'top') || (phase === 'last' && anchor === 'bottom');
      if (show) {
        if (touched.get(el)?.opacity) {
          resetProp(el, 'opacity');
          void getComputedStyle(el).opacity; // flush before transitions come back, so nothing animates
          resetProp(el, 'transition');
        }
      } else {
        setImp(el, 'transition', 'none');
        setImp(el, 'opacity', '0');
      }
    }
  }

  async function waitImages() {
    const vh = innerHeight;
    const pending = [];
    for (const img of document.images) {
      if (img.complete) continue;
      const r = img.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh || r.width === 0) continue;
      pending.push(
        new Promise((res) => {
          img.addEventListener('load', res, { once: true });
          img.addEventListener('error', res, { once: true });
        })
      );
    }
    if (pending.length) await Promise.race([Promise.all(pending), sleep(1500)]);
  }

  const api = {
    async prepare() {
      const root = document.scrollingElement || document.documentElement;
      origX = window.scrollX;
      origY = window.scrollY;
      style = document.createElement('style');
      style.textContent =
        'html,body{scroll-behavior:auto!important;scroll-snap-type:none!important}' +
        'html{scrollbar-width:none!important}' +
        'html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}';
      (document.head || document.documentElement).appendChild(style);
      addEventListener('keydown', onKey, true);
      try { await Promise.race([document.fonts?.ready, sleep(800)]); } catch (_) { /* ignore */ }
      await frame();

      const vw = innerWidth;
      const vh = innerHeight;
      const rootExtent = rootScrollable(root) ? root.scrollHeight - root.clientHeight : 0;
      if (rootExtent < vh * 0.25) {
        const c = findContainer();
        if (c && c.scrollHeight - c.clientHeight > rootExtent) target = c;
      }

      let clip;
      let totalH;
      if (target) {
        origTargetTop = target.scrollTop;
        setImp(target, 'scroll-behavior', 'auto');
        setImp(target, 'scroll-snap-type', 'none');
        target.scrollTop = 0;
        const r = target.getBoundingClientRect();
        const cx = r.left + target.clientLeft;
        const cy = r.top + target.clientTop;
        const x = Math.max(0, cx);
        const y = Math.max(0, cy);
        clip = {
          x,
          y,
          w: Math.min(cx + target.clientWidth, vw) - x,
          h: Math.min(cy + target.clientHeight, vh) - y,
        };
        totalH = target.scrollHeight;
      } else {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        const std = document.compatMode === 'CSS1Compat';
        clip = {
          x: 0,
          y: 0,
          w: std ? document.documentElement.clientWidth : vw,
          h: std ? document.documentElement.clientHeight : vh,
        };
        totalH = Math.max(root.scrollHeight, clip.h);
      }
      await frame();
      scan();
      return { mode: target ? 'element' : 'window', vw, vh, clip, totalH, dpr: devicePixelRatio };
    },

    async scrollTo(y, phase) {
      if (target) target.scrollTop = y;
      else window.scrollTo({ top: y, left: 0, behavior: 'instant' });
      await frame();
      scan();
      applyPhase(phase);
      await waitImages();
      await frame();
      await frame();
      return { y: target ? target.scrollTop : window.scrollY, stop: stopKey };
    },

    restore() {
      removeEventListener('keydown', onKey, true);
      // bring hidden fixed elements back before their transitions return, so nothing fades in
      for (const el of touched.keys()) resetProp(el, 'opacity');
      void document.documentElement.offsetHeight;
      for (const el of touched.keys()) void getComputedStyle(el).opacity;
      for (const [el, saved] of touched) for (const prop of Object.keys(saved)) resetProp(el, prop);
      touched.clear();
      fixed.clear();
      style?.remove();
      if (target) target.scrollTop = origTargetTop;
      window.scrollTo({ top: origY, left: origX, behavior: 'instant' });
      delete window.__hanjang;
      return true;
    },
  };

  window.__hanjang = api;
})();
