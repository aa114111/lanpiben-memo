// 录音机 + 音频库（录音 / MP3 共用列表与播放器）

import {
  $, $$, esc, svg, fmtClock, fmtDate, fmtSize, uid,
  toast, confirmDialog, promptDialog, shareOrDownload,
} from './util.js';
import * as db from './db.js';
import * as player from './player.js';
import { convertToMp3, canEncodeMp3 } from './mp3.js';

const COLLECTIONS = {
  recording: { store: 'recordings', list: '#recList', empty: '#recEmpty', count: '#recCount' },
  music: { store: 'tracks', list: '#musicList', empty: '#musicEmpty', count: '#musicCount' },
};

const items = { recording: [], music: [] };
let goToTab = () => {};
let rec = null; // 正在进行的录音

/* ============================================================
   初始化
   ============================================================ */

export async function initMedia(opts = {}) {
  goToTab = opts.goToTab || goToTab;

  for (const kind of Object.keys(COLLECTIONS)) {
    const cfg = COLLECTIONS[kind];
    const listEl = $(cfg.list);
    listEl.addEventListener('click', (e) => onListClick(kind, e));
    listEl.addEventListener('input', (e) => onSeekInput(kind, e));
    listEl.addEventListener('change', (e) => {
      const seekEl = e.target.closest('.media-seek');
      if (seekEl) delete seekEl.dataset.seeking;
    });
    try {
      const rows = await db.all(cfg.store);
      items[kind] = rows.sort((a, b) => b.createdAt - a.createdAt);
    } catch (err) {
      console.error(err);
      items[kind] = [];
      toast('读取本机音频失败');
    }
    render(kind);
  }

  player.subscribe(onPlayerEvent);
  bindRecorder();
  bindImport();
}

/* ============================================================
   列表渲染
   ============================================================ */

function metaText(item) {
  const dur = item.duration > 0 ? fmtClock(item.duration) : '时长未知';
  return `${dur} · ${fmtSize(item.size)} · ${fmtDate(item.createdAt)}`;
}

function itemHtml(kind, item) {
  const actions = [
    kind === 'recording' && canEncodeMp3()
      ? `<button class="icon-btn sm" type="button" data-act="mp3" title="转成 MP3 存入音频库" aria-label="把 ${esc(item.name)} 转成 MP3">${svg('mp3')}</button>`
      : '',
    `<button class="icon-btn sm" type="button" data-act="rename" title="重命名" aria-label="重命名 ${esc(item.name)}">${svg('pencil')}</button>`,
    `<button class="icon-btn sm" type="button" data-act="download" title="导出文件" aria-label="导出 ${esc(item.name)}">${svg('download')}</button>`,
    `<button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除 ${esc(item.name)}">${svg('trash')}</button>`,
  ].join('');

  return `<div class="media-item" data-kind="${kind}" data-id="${esc(item.id)}">
    <button class="media-play" type="button" data-act="play" aria-label="播放 ${esc(item.name)}">${svg('play')}</button>
    <div class="media-main">
      <div class="media-top">
        <span class="media-name">${esc(item.name)}</span>
        <span class="media-clock">${fmtClock(0)}</span>
      </div>
      <input class="media-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="${esc(item.name)} 的播放进度">
      <div class="media-sub">
        <span class="media-meta">${esc(metaText(item))}</span>
        <span class="media-actions">${actions}</span>
      </div>
    </div>
  </div>`;
}

function render(kind) {
  const cfg = COLLECTIONS[kind];
  const listEl = $(cfg.list);
  listEl.innerHTML = items[kind].map((item) => itemHtml(kind, item)).join('');
  $(cfg.empty).hidden = items[kind].length > 0;
  $(cfg.count).textContent = items[kind].length ? `${items[kind].length} 条` : '';
  syncPlayerUi();
}

function itemDuration(kind, id) {
  const item = (items[kind] || []).find((x) => x.id === id);
  return item && item.duration > 0 ? item.duration : 0;
}

function findItemEl(kind, id) {
  return document.querySelector(`.media-item[data-kind="${kind}"][data-id="${CSS.escape(id)}"]`);
}

function applyTime(el, time, duration) {
  const seekEl = el.querySelector('.media-seek');
  const clockEl = el.querySelector('.media-clock');
  const dur = duration > 0 ? duration : 0;
  const frac = dur > 0 ? Math.min(1, Math.max(0, time / dur)) : 0;
  if (seekEl && seekEl.dataset.seeking !== '1') {
    seekEl.value = String(Math.round(frac * 1000));
    seekEl.style.setProperty('--p', String((frac * 100).toFixed(2)));
  }
  if (clockEl) clockEl.textContent = fmtClock(time);
}

function syncPlayerUi() {
  const s = player.getState();
  for (const kind of Object.keys(COLLECTIONS)) {
    $$(`${COLLECTIONS[kind].list} .media-item`).forEach((el) => {
      const active = s.kind === kind && s.id === el.dataset.id;
      const playing = active && s.playing;
      el.classList.toggle('is-active', active);
      el.classList.toggle('is-playing', playing);
      const use = el.querySelector('.media-play use');
      if (use) use.setAttribute('href', playing ? '#i-pause' : '#i-play');
      const name = el.querySelector('.media-name');
      el.querySelector('.media-play').setAttribute('aria-label', `${playing ? '暂停' : '播放'} ${name ? name.textContent : ''}`);
      if (active) applyTime(el, s.time, s.duration || itemDuration(kind, el.dataset.id));
      else applyTime(el, 0, itemDuration(kind, el.dataset.id));
    });
  }
}

function onPlayerEvent(ev) {
  if (ev.type === 'time') {
    if (!ev.kind || !ev.id) return;
    const el = findItemEl(ev.kind, ev.id);
    if (el) applyTime(el, ev.time, ev.duration || itemDuration(ev.kind, ev.id));
    return;
  }
  if (ev.type === 'meta' && ev.kind && ev.id && ev.duration > 0) {
    // 用真实时长补全（或修正）记录
    const item = (items[ev.kind] || []).find((x) => x.id === ev.id);
    if (item && Math.abs((item.duration || 0) - ev.duration) > 1) {
      item.duration = ev.duration;
      db.put(COLLECTIONS[ev.kind].store, item).catch(() => {});
      const el = findItemEl(ev.kind, ev.id);
      const meta = el && el.querySelector('.media-meta');
      if (meta) meta.textContent = metaText(item);
    }
  }
  if (ev.type === 'error') {
    toast('这个文件无法播放，可能格式不受支持');
  }
  syncPlayerUi();
}

/* ============================================================
   列表操作
   ============================================================ */

function onListClick(kind, e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const wrap = btn.closest('.media-item');
  if (!wrap) return;
  const item = items[kind].find((x) => x.id === wrap.dataset.id);
  if (!item) return;

  switch (btn.dataset.act) {
    case 'play':
      player.toggle(kind, item);
      break;
    case 'rename':
      renameItem(kind, item);
      break;
    case 'download':
      exportItem(kind, item);
      break;
    case 'delete':
      deleteItem(kind, item);
      break;
    case 'mp3':
      convertItem(item, btn);
      break;
    default:
      break;
  }
}

function onSeekInput(kind, e) {
  const seekEl = e.target.closest('.media-seek');
  if (!seekEl) return;
  const wrap = seekEl.closest('.media-item');
  if (!wrap) return;
  const s = player.getState();
  if (s.kind !== kind || s.id !== wrap.dataset.id) return; // 只有当前播放项可以拖动
  seekEl.dataset.seeking = '1';
  const frac = Number(seekEl.value) / 1000;
  seekEl.style.setProperty('--p', String((frac * 100).toFixed(2)));
  player.seek(frac);
}

async function renameItem(kind, item) {
  const name = await promptDialog({
    title: kind === 'recording' ? '重命名录音' : '重命名音频',
    value: item.name,
    placeholder: '名称',
    maxLength: 80,
  });
  if (!name || name === item.name) return;
  item.name = name;
  try {
    await db.put(COLLECTIONS[kind].store, item);
  } catch (err) {
    console.error(err);
    toast('保存失败，请重试');
    return;
  }
  render(kind);
  toast('已重命名');
}

async function deleteItem(kind, item) {
  const ok = await confirmDialog({
    title: kind === 'recording' ? '删除这段录音？' : '删除这个音频？',
    message: `“${item.name}”删除后无法恢复。`,
    confirmText: '删除',
  });
  if (!ok) return;
  const s = player.getState();
  if (s.kind === kind && s.id === item.id) player.stop();
  try {
    await db.del(COLLECTIONS[kind].store, item.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  items[kind] = items[kind].filter((x) => x.id !== item.id);
  render(kind);
  toast('已删除');
}

async function exportItem(kind, item) {
  const ext = extForMime(item.mime || item.blob.type);
  const base = item.name.replace(/\.(mp3|mp2|m4a|m4b|mp4|aac|wav|wave|flac|ogg|oga|opus|webm|mka|3gp|3gpp|amr)$/i, '');
  const fileName = `${base}.${ext}`;
  try {
    const result = await shareOrDownload(item.blob, fileName, item.name);
    if (result === 'shared') toast('已打开分享');
    else if (result === 'downloaded') toast(`已导出 ${fileName}`);
  } catch (err) {
    console.error(err);
    toast('导出失败');
  }
}

async function convertItem(item, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('btn-busy');
  const oldLabel = btn.title;
  btn.title = '转换中…';
  try {
    const { blob, duration } = await convertToMp3(item.blob, (ratio) => {
      btn.title = `转换中 ${Math.round(ratio * 100)}%`;
    });
    const track = {
      id: uid(),
      name: `${item.name}（MP3）`,
      mime: 'audio/mpeg',
      size: blob.size,
      duration: duration || item.duration || 0,
      createdAt: Date.now(),
      source: 'converted',
      blob,
    };
    await db.put('tracks', track);
    items.music.unshift(track);
    render('music');
    toast('已转成 MP3，存入音频库', { label: '去看看', onClick: () => goToTab('music') });
  } catch (err) {
    console.error(err);
    toast(err && err.message ? `转换失败：${err.message}` : '转换失败，请重试');
  } finally {
    btn.disabled = false;
    btn.classList.remove('btn-busy');
    btn.title = oldLabel;
  }
}

/* ============================================================
   导入 MP3 / 音频文件
   ============================================================ */

// 常见音频格式 → MIME（都是手机 WebView / 浏览器能直接播放的格式）
export const MIME_BY_EXT = {
  mp3: 'audio/mpeg', mp2: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4',
  aac: 'audio/aac', wav: 'audio/wav', wave: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', webm: 'audio/webm', mka: 'audio/x-matroska',
  '3gp': 'audio/3gpp', '3gpp': 'audio/3gpp', amr: 'audio/amr',
};

export function guessMime(fileName) {
  const parts = String(fileName).split('.');
  if (parts.length < 2) return '';
  return MIME_BY_EXT[parts.pop().toLowerCase()] || '';
}

export function extForMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mpeg')) return 'mp3';
  if (m.includes('webm')) return 'webm';
  if (m.includes('matroska')) return 'mka';
  if (m.includes('mp4') || m.includes('m4a')) return 'm4a';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('wav')) return 'wav';
  if (m.includes('flac')) return 'flac';
  if (m.includes('3gp')) return '3gp';
  if (m.includes('amr')) return 'amr';
  if (m.includes('aac')) return 'aac';
  return 'audio';
}

function probeDuration(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      a.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(0), 6000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => finish(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0);
    a.onerror = () => finish(0);
    a.src = url;
  });
}

async function importFiles(files) {
  const MAX_BYTES = 300 * 1024 * 1024;
  let saved = 0;
  let skipped = 0;
  let tooBig = 0;
  let failed = 0;

  for (const file of files) {
    // 有些文件选择器给不出类型（比如从网盘/下载目录选的），就按扩展名判断
    const mime = file.type && file.type.startsWith('audio/') ? file.type : guessMime(file.name || '');
    if (!mime) { skipped++; continue; }
    if (file.size > MAX_BYTES) { tooBig++; continue; }
    try {
      const blob = file.type === mime ? file : new Blob([file], { type: mime });
      const duration = await probeDuration(blob);
      const item = {
        id: uid(),
        name: file.name.replace(/\.[^.]+$/, '') || '未命名音频',
        mime,
        size: blob.size,
        duration,
        createdAt: Date.now(),
        source: 'import',
        blob,
      };
      await db.put('tracks', item);
      items.music.unshift(item);
      saved++;
    } catch (err) {
      console.error(err);
      failed++;
    }
  }

  if (saved > 0 || skipped + tooBig + failed > 0) {
    items.music.sort((a, b) => b.createdAt - a.createdAt);
    render('music');
  }

  const parts = [];
  if (saved > 0) parts.push(`已保存 ${saved} 个文件`);
  if (skipped > 0) parts.push(`${skipped} 个不是音频文件`);
  if (tooBig > 0) parts.push(`${tooBig} 个超过 300 MB`);
  if (failed > 0) parts.push(`${failed} 个保存失败`);
  if (!parts.length) return;

  if (saved > 0) {
    toast(parts.join('，'), { label: '播放', onClick: () => {
      const first = items.music[0];
      if (first) player.play('music', first);
    } });
  } else {
    toast(parts.join('，'));
  }
}

function bindImport() {
  const input = $('#fileInput');
  const btn = $('#importBtn');
  btn.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) await importFiles(files);
  });
}

/* ============================================================
   录音机
   ============================================================ */

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

function pickMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const m of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}

function bindRecorder() {
  $('#recBtn').addEventListener('click', () => {
    if (rec) {
      if (!rec.stopping) stopRecording();
    } else {
      startRecording();
    }
  });
  // 录音中离开或刷新页面时提醒
  window.addEventListener('beforeunload', (e) => {
    if (rec) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function setRecorderUi(recording, stateText) {
  const box = $('#recorder');
  box.classList.toggle('is-recording', recording);
  $('#recBtn').setAttribute('aria-label', recording ? '停止录音并保存' : '开始录音');
  const texts = {
    idle: '点击开始录音',
    starting: '正在打开麦克风…',
    recording: '正在录音，再点一次停止并保存',
    stopping: '正在保存…',
  };
  $('#recState').textContent = texts[stateText] || texts.idle;
  $('#recLevel').style.width = '0%';
}

async function startRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('这个环境不支持录音，请换用手机自带浏览器或 Chrome');
    return;
  }
  if (rec) return;

  const btn = $('#recBtn');
  btn.disabled = true;
  setRecorderUi(false, 'starting');

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    console.warn('getUserMedia failed', err);
    btn.disabled = false;
    setRecorderUi(false, 'idle');
    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      toast('没有麦克风权限，请在系统或浏览器设置里允许后再试');
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      toast('没有找到可用的麦克风');
    } else {
      toast('打不开麦克风，请检查是否被其它应用占用');
    }
    return;
  }

  const mime = pickMime();
  let mr;
  try {
    mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch (err) {
    try {
      mr = new MediaRecorder(stream);
    } catch (err2) {
      stream.getTracks().forEach((t) => t.stop());
      btn.disabled = false;
      setRecorderUi(false, 'idle');
      toast('这台设备无法开始录音');
      return;
    }
  }

  rec = {
    mr,
    stream,
    chunks: [],
    mimeType: mr.mimeType || mime || 'audio/webm',
    startedAt: Date.now(),
    elapsed: 0,
    timerId: 0,
    rafId: 0,
    audioCtx: null,
    stopping: false,
    finalized: false,
  };

  mr.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) rec && rec.chunks.push(e.data);
  };
  mr.onerror = (e) => {
    console.error('MediaRecorder error', e);
    toast('录音出错了，正在保存已录的部分');
    if (rec && !rec.stopping) stopRecording();
  };
  mr.onstop = () => finalizeRecording();

  // 音量指示
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    rec.audioCtx = new AC();
    if (rec.audioCtx.state === 'suspended') rec.audioCtx.resume().catch(() => {});
    const source = rec.audioCtx.createMediaStreamSource(stream);
    const analyser = rec.audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const levelEl = $('#recLevel');
    const loop = () => {
      if (!rec || !rec.audioCtx) return;
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      const pct = Math.min(100, Math.round(rms * 320));
      levelEl.style.width = (pct < 3 ? 3 : pct) + '%';
      rec.rafId = requestAnimationFrame(loop);
    };
    rec.rafId = requestAnimationFrame(loop);
  } catch (err) {
    console.warn('音量指示不可用', err);
  }

  try {
    mr.start(1000);
  } catch (err) {
    console.error(err);
    cleanupRecorder();
    btn.disabled = false;
    setRecorderUi(false, 'idle');
    toast('无法开始录音，请重试');
    return;
  }

  btn.disabled = false;
  setRecorderUi(true, 'recording');
  $('#recTime').textContent = '00:00';

  // 计时 + 最长 60 分钟自动停止
  rec.timerId = setInterval(() => {
    if (!rec) return;
    rec.elapsed = (Date.now() - rec.startedAt) / 1000;
    $('#recTime').textContent = fmtClock(rec.elapsed);
    if (rec.elapsed >= 3600 && !rec.stopping) {
      toast('单次录音最长 60 分钟，已自动停止并保存');
      stopRecording();
    }
  }, 250);
}

function setRecStateText(text) {
  $('#recState').textContent = text;
}

function stopRecording() {
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  setRecStateText('正在保存…');
  $('#recBtn').disabled = true;
  try {
    rec.mr.stop();
  } catch (err) {
    console.warn('stop failed', err);
    finalizeRecording();
  }
}

function cleanupRecorder() {
  if (!rec) return;
  clearInterval(rec.timerId);
  if (rec.rafId) cancelAnimationFrame(rec.rafId);
  try { rec.stream.getTracks().forEach((t) => t.stop()); } catch (_) { /* 忽略 */ }
  if (rec.audioCtx) {
    try { rec.audioCtx.close(); } catch (_) { /* 忽略 */ }
  }
  rec = null;
  $('#recBtn').disabled = false;
}

async function finalizeRecording() {
  if (!rec || rec.finalized) return;
  rec.finalized = true;
  const done = rec;
  const duration = Math.max(0, (Date.now() - done.startedAt) / 1000);
  const blob = done.chunks.length ? new Blob(done.chunks, { type: done.mimeType }) : null;

  cleanupRecorder();
  setRecorderUi(false, 'idle');
  $('#recTime').textContent = '00:00';

  if (!blob || blob.size < 64) {
    toast('录音太短，没有保存');
    return;
  }

  const now = Date.now();
  const item = {
    id: uid(),
    name: `录音 ${fmtDate(now)}`,
    mime: done.mimeType,
    size: blob.size,
    duration,
    createdAt: now,
    source: 'record',
    blob,
  };

  try {
    await db.put('recordings', item);
  } catch (err) {
    console.error(err);
    toast('保存录音失败，可能是存储空间不足');
    return;
  }
  items.recording.unshift(item);
  render('recording');
  toast('录音已保存', { label: '播放', onClick: () => player.play('recording', item) });
}
