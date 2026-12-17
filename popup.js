import { listCaptures, deleteCapture, clearCaptures } from './lib/db.js';

const $ = (s) => document.querySelector(s);
const RESTRICTED = [
  /^chrome:/i, /^chrome-extension:/i, /^edge:/i, /^about:/i, /^devtools:/i, /^view-source:/i, /^chrome-search:/i,
  /^https:\/\/chromewebstore\.google\.com/i, /^https:\/\/chrome\.google\.com\/webstore/i,
];
const RING = 238.76;

let tab = null;
let busy = false;
let restricted = false;
let objectUrls = [];

init();

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  $('#btn-full').addEventListener('click', () => start('full'));
  $('#btn-visible').addEventListener('click', () => start('visible'));
  $('#btn-stop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'stop' }));
  $('#btn-cancel').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'cancel' }));
  $('#open-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  setupClearAll();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && busy) {
      e.preventDefault();
      chrome.runtime.sendMessage({ type: 'stop' });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'state') render(msg.state);
  });

  showShortcuts();
  checkPage();
  render(await chrome.runtime.sendMessage({ type: 'get-state' }));
  renderRecent();
}

function start(mode) {
  if (!tab || restricted) return;
  const { id, windowId, index, title, url, favIconUrl, width } = tab;
  chrome.runtime.sendMessage({ type: 'capture', mode, tab: { id, windowId, index, title, url, favIconUrl, width } });
  render({ status: 'preparing', mode });
}

async function showShortcuts() {
  const cmds = await chrome.commands.getAll();
  for (const c of cmds) {
    const el = c.name === 'capture-full' ? $('#kbd-full') : c.name === 'capture-visible' ? $('#kbd-visible') : null;
    if (el && c.shortcut) {
      el.textContent = c.shortcut;
      el.hidden = false;
    }
  }
}

function checkPage() {
  if (!tab?.url) return;
  restricted = RESTRICTED.some((re) => re.test(tab.url));
  if (restricted) {
    $('#btn-full').disabled = true;
    $('#btn-visible').disabled = true;
    showNotice('이 페이지는 브라우저 보안 정책 때문에 캡처할 수 없어요. 일반 웹페이지에서 눌러 주세요.', 'info');
  }
}

function showNotice(text, kind = '') {
  const n = $('#notice');
  n.textContent = text;
  n.className = `notice ${kind}`;
  n.hidden = !text;
}

function render(state) {
  if (!state) return;
  const working = ['preparing', 'capturing', 'saving'].includes(state.status);
  busy = working;
  $('#view-idle').hidden = working;
  $('#view-busy').hidden = !working;

  if (!working) {
    if (state.status === 'error') showNotice(state.message);
    else if (!restricted) showNotice('');
    return;
  }

  const view = $('#view-busy');
  const total = state.total || 0;
  const done = state.done || 0;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const determinate = state.status === 'capturing' && total > 1;
  view.classList.toggle('indeterminate', !determinate);
  $('#pct').textContent = pct;
  $('#ring-bar').style.strokeDashoffset = determinate ? RING * (1 - done / total) : '';

  let title = '준비 중…';
  let sub = ' ';
  if (state.status === 'capturing') {
    title = state.mode === 'visible' ? '화면을 담는 중…' : '페이지를 훑으며 담는 중…';
    if (total > 1) sub = `${done} / ${total} 화면`;
  } else if (state.status === 'saving') {
    title = '한 장으로 정리하는 중…';
  }
  if (state.stopping === 'stop') {
    title = '멈추는 중… 곧 열어 드릴게요';
  } else if (state.stopping === 'cancel') {
    title = '취소하는 중…';
  }
  $('#busy-title').textContent = title;
  $('#busy-sub').textContent = sub;

  const canStop = state.status === 'capturing' && state.mode !== 'visible' && !state.stopping;
  $('#btn-stop').disabled = !canStop;
  $('#btn-cancel').hidden = state.status === 'saving' || !!state.stopping;
}

// ---------- recent captures ----------

function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}일 전`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

async function renderRecent() {
  const list = (await listCaptures()).slice(0, 6);
  objectUrls.forEach(URL.revokeObjectURL);
  objectUrls = [];
  const grid = $('#grid');
  grid.textContent = '';
  $('#empty').hidden = list.length > 0;
  $('#clear-all').hidden = list.length === 0;

  list.forEach((rec, i) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.animationDelay = `${i * 35}ms`;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');

    let thumb;
    if (rec.thumb) {
      thumb = document.createElement('img');
      const u = URL.createObjectURL(rec.thumb);
      objectUrls.push(u);
      thumb.src = u;
      thumb.alt = '';
      thumb.className = 'thumb';
    } else {
      thumb = document.createElement('div');
      thumb.className = 'thumb placeholder';
      thumb.textContent = '🖼';
    }
    card.append(thumb);

    const chip = document.createElement('span');
    chip.className = `chip${rec.partial ? ' warn' : ''}`;
    chip.textContent = rec.partial ? '중간까지' : rec.mode === 'visible' || rec.note === 'fallback' ? '화면' : '전체';
    card.append(chip);

    const del = document.createElement('button');
    del.className = 'del';
    del.title = '삭제';
    del.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteCapture(rec.id);
      renderRecent();
    });
    card.append(del);

    const info = document.createElement('span');
    info.className = 'info';
    const t = document.createElement('span');
    t.className = 't';
    if (rec.favicon && /^(https?:|data:)/.test(rec.favicon)) {
      const f = document.createElement('img');
      f.src = rec.favicon;
      f.alt = '';
      f.onerror = () => f.remove();
      t.append(f);
    }
    const tt = document.createElement('span');
    tt.textContent = rec.title || host(rec.url) || '제목 없음';
    t.append(tt);
    const m = document.createElement('span');
    m.className = 'm';
    m.textContent = [ago(rec.createdAt), host(rec.url)].filter(Boolean).join(' · ');
    info.append(t, m);
    card.append(info);

    const open = () => chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html#${rec.id}`) });
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') open();
    });
    grid.append(card);
  });
}

function setupClearAll() {
  const btn = $('#clear-all');
  let armed = 0;
  btn.addEventListener('click', async () => {
    if (!armed) {
      btn.textContent = '정말 다 지울까요?';
      btn.classList.add('danger');
      armed = setTimeout(() => {
        armed = 0;
        btn.textContent = '모두 지우기';
        btn.classList.remove('danger');
      }, 2500);
      return;
    }
    clearTimeout(armed);
    armed = 0;
    btn.textContent = '모두 지우기';
    btn.classList.remove('danger');
    await clearCaptures();
    renderRecent();
  });
}
