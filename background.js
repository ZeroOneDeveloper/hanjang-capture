import { saveCapture, pruneCaptures } from './lib/db.js';

const SHOT_GAP = 560; // Chrome allows ~2 captureVisibleTab calls per second
const MAX_HEIGHT = 60000; // CSS px; stops endless pages from running forever
const KEEP = 12; // captures kept in history
const ACCENT = '#FF4F6D';

let state = { status: 'idle' };
let job = null;
let lastShot = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CaptureError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// ---------- state / UI ----------

function setState(patch) {
  state = { ...state, ...patch };
  chrome.runtime.sendMessage({ type: 'state', state }).catch(() => {});
  updateBadge();
}

function updateBadge() {
  let text = '';
  if (state.status === 'capturing' && state.total > 1) {
    text = `${Math.min(99, Math.floor((state.done / state.total) * 100))}%`;
  } else if (['preparing', 'capturing', 'saving'].includes(state.status)) {
    text = '…';
  } else if (state.status === 'error') {
    text = '!';
  }
  chrome.action.setBadgeBackgroundColor({ color: state.status === 'error' ? '#E5484D' : ACCENT });
  chrome.action.setBadgeTextColor?.({ color: '#FFFFFF' });
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({
    title: state.status === 'error' ? `한장 — ${state.message}` : '한장 — 전체 페이지 캡처',
  });
}

function requestStop(kind) {
  if (!job) return;
  job[kind] = true;
  setState({ stopping: kind });
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  switch (msg?.type) {
    case 'get-state':
      reply(state);
      return;
    case 'capture':
      start(msg.tab, msg.mode);
      reply({ ok: true });
      return;
    case 'stop':
      requestStop('stop');
      reply({ ok: true });
      return;
    case 'cancel':
      requestStop('cancel');
      reply({ ok: true });
      return;
  }
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (job) return requestStop('stop'); // pressing a shortcut mid-capture = stop and show what we have
  if (!tab) return;
  if (command === 'capture-full') start(tab, 'full');
  if (command === 'capture-visible') start(tab, 'visible');
});

// ---------- capture flow ----------

async function start(tab, mode) {
  if (job || !tab) return;
  job = { stop: false, cancel: false };
  setState({ status: 'preparing', mode, done: 0, total: 0, message: '', stopping: false });
  try {
    const shot = mode === 'visible' ? await shootVisible(tab) : await shootFull(tab, job);
    setState({ status: 'saving' });
    const id = await persist(tab, shot);
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`editor.html#${id}`),
      windowId: tab.windowId,
      index: tab.index + 1,
      openerTabId: tab.id,
    });
    setState({ status: 'idle', lastId: id });
  } catch (err) {
    if (err?.code === 'cancelled') {
      setState({ status: 'idle' });
    } else {
      console.warn('[한장] capture failed', err);
      setState({ status: 'error', message: humanize(err) });
      setTimeout(() => {
        if (!job && state.status === 'error') setState({ status: 'idle', message: '' });
      }, 12000);
    }
  } finally {
    job = null;
    setState({ stopping: false });
  }
}

function humanize(err) {
  const m = String(err?.message || err);
  if (err?.code === 'tab-switched') return '캡처 도중 다른 탭으로 바뀌어서 멈췄어요. 끝날 때까지 이 탭을 띄워 두세요.';
  if (err?.code === 'page-changed') return '캡처 도중 페이지가 바뀌었어요. 다시 시도해 주세요.';
  if (/cannot be scripted|Cannot access|chrome:\/\/|edge:\/\/|extensions gallery|permission|activeTab/i.test(m)) {
    return '이 페이지는 브라우저 보안 정책상 캡처할 수 없어요.';
  }
  if (/No (window|tab)/i.test(m)) return '캡처할 탭을 찾지 못했어요.';
  return `캡처하지 못했어요 (${m.slice(0, 90)})`;
}

async function grab(windowId) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastShot + SHOT_GAP - Date.now();
    if (wait > 0) await sleep(wait);
    lastShot = Date.now();
    try {
      const url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      return await (await fetch(url)).blob();
    } catch (err) {
      if (attempt < 3 && /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test(String(err?.message))) continue;
      throw err;
    }
  }
}

async function ensureActive(tabId, windowId) {
  const [active] = await chrome.tabs.query({ active: true, windowId });
  if (active?.id !== tabId) throw new CaptureError('tab-switched');
}

async function shootVisible(tab) {
  let vw = tab.width || null;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => innerWidth });
    if (res?.result) vw = res.result;
  } catch (_) {
    /* scripting not allowed here: tab.width is close enough */
  }
  const blob = await grab(tab.windowId);
  return { mode: 'visible', blobs: [blob], frames: [{ y: 0 }], clip: null, vw };
}

async function shootFull(tab, job) {
  const tabId = tab.id;
  const windowId = tab.windowId;

  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['page-agent.js'] });
  } catch (_) {
    // e.g. PDF viewer, file:// without access: still give the user the visible part
    return { ...(await shootVisible(tab)), note: 'fallback' };
  }

  const call = async (method, ...args) => {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (m, a) => (window.__hanjang ? window.__hanjang[m](...a) : null),
      args: [method, args],
    });
    return res?.result ?? null;
  };

  try {
    const m = await call('prepare');
    if (!m) throw new CaptureError('page-changed');

    const step = Math.max(1, m.clip.h);
    const total = Math.min(m.totalH, MAX_HEIGHT);
    const maxY = Math.max(0, total - step);
    const positions = [];
    for (let y = 0; ; y += step) {
      positions.push(Math.min(y, maxY));
      if (y >= maxY) break;
    }

    setState({ status: 'capturing', done: 0, total: positions.length });
    const frames = [];
    const blobs = [];
    let stoppedByUser = false;

    for (let i = 0; i < positions.length; i++) {
      if (job.cancel) throw new CaptureError('cancelled');
      if (job.stop && frames.length) { stoppedByUser = true; break; }

      const phase =
        positions.length === 1 ? 'only' : i === 0 ? 'first' : i === positions.length - 1 ? 'last' : 'middle';
      const r = await call('scrollTo', positions[i], phase);
      if (!r) throw new CaptureError('page-changed');
      if (r.stop) job.stop = true; // Esc pressed on the page
      if (job.cancel) throw new CaptureError('cancelled');
      if (job.stop && frames.length) { stoppedByUser = true; break; }
      if (frames.length && r.y <= frames[frames.length - 1].y) break; // page got shorter while we scrolled

      if (i === 0) await sleep(250); // let headers settle after jumping to the top
      await ensureActive(tabId, windowId);
      blobs.push(await grab(windowId));
      frames.push({ y: r.y });
      setState({ done: i + 1 });
    }
    if (job.cancel) throw new CaptureError('cancelled');

    return {
      mode: 'full',
      blobs,
      frames,
      clip: m.clip,
      vw: m.vw,
      scrollMode: m.mode,
      partial: stoppedByUser,
      truncated: !stoppedByUser && m.totalH > MAX_HEIGHT,
    };
  } finally {
    await call('restore').catch(() => {});
  }
}

// Turn CSS-pixel measurements into image-pixel geometry and store everything.
async function persist(tab, shot) {
  const first = await createImageBitmap(shot.blobs[0]);
  const fw = first.width;
  const fh = first.height;
  const scale = fw / (shot.vw || fw);

  let sx = 0;
  let sy = 0;
  let W = fw;
  let sh = fh;
  if (shot.clip) {
    sx = Math.max(0, Math.round(shot.clip.x * scale));
    sy = Math.max(0, Math.round(shot.clip.y * scale));
    W = Math.max(1, Math.min(Math.round(shot.clip.w * scale), fw - sx));
    sh = Math.max(1, Math.min(Math.ceil(shot.clip.h * scale), fh - sy));
  }
  const frames = shot.frames.map((f) => ({ y: Math.round(f.y * scale) }));
  const H = Math.max(...frames.map((f) => f.y + sh));
  const geo = { W, H, scale, fw, fh, sx, sy, sh, frames };

  let thumb = null;
  try {
    const tw = 480;
    const srcH = Math.min(sh, Math.round(W * 0.75));
    const th = Math.max(1, Math.round((tw * srcH) / W));
    const oc = new OffscreenCanvas(tw, th);
    const ctx = oc.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(first, sx, sy, W, srcH, 0, 0, tw, th);
    thumb = await oc.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  } catch (_) {
    /* thumbnail is optional */
  }
  first.close();

  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  await saveCapture(
    {
      id,
      createdAt: Date.now(),
      title: tab.title || '',
      url: tab.url || '',
      favicon: tab.favIconUrl || '',
      mode: shot.mode,
      scrollMode: shot.scrollMode || null,
      partial: !!shot.partial,
      truncated: !!shot.truncated,
      note: shot.note || '',
      geo,
      thumb,
    },
    shot.blobs
  );
  await pruneCaptures(KEEP);
  return id;
}
