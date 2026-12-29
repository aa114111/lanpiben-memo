// 手写涂鸦页：在空白页上用手指/鼠标写字画画，可撤销、清除、存到本机并导出 PNG。

import { $, $$, esc, svg, uid, fmtDate, fmtSize, toast, confirmDialog, shareOrDownload, safeFileName } from './util.js';
import * as db from './db.js';

const COLORS = [
  ['#1a2138', '墨黑'],
  ['#23409a', '蓝'],
  ['#c03d2b', '朱红'],
  ['#1c7657', '墨绿'],
];
const SIZES = [3, 6, 11];

let strokes = [];      // [{ color, size, points:[{x,y}] }]，坐标是 0~1 的比例
let drawing = null;    // 正在画的一笔
let color = COLORS[0][0];
let size = SIZES[1];
let canvas = null;
let ctx = null;
let thumbUrls = [];
let items = [];        // 已保存的涂鸦 [{ id, name, size, createdAt, blob }]

export async function initSketch() {
  const colorsEl = $('#sketchColors');
  const sizesEl = $('#sketchSizes');
  if (!colorsEl || !sizesEl) return;

  colorsEl.innerHTML = COLORS.map(([hex, label]) => `<button class="swatch${hex === color ? ' is-active' : ''}" type="button" data-color="${hex}" style="--sw:${hex}" aria-label="${label}" aria-pressed="${hex === color ? 'true' : 'false'}" title="${label}"></button>`).join('');
  sizesEl.innerHTML = SIZES.map((n) => `<button class="swatch-dot${n === size ? ' is-active' : ''}" type="button" data-size="${n}" aria-label="${n} 像素笔" aria-pressed="${n === size ? 'true' : 'false'}" title="笔粗 ${n}"><span style="width:${Math.max(4, n)}px;height:${Math.max(4, n)}px"></span></button>`).join('');

  colorsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-color]');
    if (!btn) return;
    color = btn.dataset.color;
    $$('#sketchColors .swatch').forEach((el) => {
      const on = el.dataset.color === color;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  });
  sizesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-size]');
    if (!btn) return;
    size = Number(btn.dataset.size);
    $$('#sketchSizes .swatch-dot').forEach((el) => {
      const on = Number(el.dataset.size) === size;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  });

  $('#sketchUndo').addEventListener('click', undo);
  $('#sketchClear').addEventListener('click', clearBoard);
  $('#sketchSave').addEventListener('click', saveSketch);
  $('#sketchList').addEventListener('click', onListClick);

  canvas = $('#sketchCanvas');
  ctx = canvas ? canvas.getContext('2d') : null;
  if (ctx) {
    bindDrawing();
    window.addEventListener('resize', resizeCanvas);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => resizeCanvas());
      ro.observe(canvas);
    }
    resizeCanvas();
  }
  updateToolButtons();

  try {
    items = await db.all('sketches');
  } catch (err) {
    console.error(err);
    toast('读取涂鸦失败');
    items = [];
  }
  items.sort((a, b) => b.createdAt - a.createdAt);
  renderList();
}

/* ============================================================
   画布
   ============================================================ */

function resizeCanvas() {
  if (!canvas || !ctx) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (canvas.width === w && canvas.height === h) return;
  canvas.width = w;
  canvas.height = h;
  redraw();
}

function drawStroke(stroke) {
  const w = canvas.width;
  const h = canvas.height;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.size * (w / Math.max(1, canvas.getBoundingClientRect().width));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const pts = stroke.points.map((p) => ({ x: p.x * w, y: p.y * h }));
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  // 用相邻点的中点做二次曲线，笔画更顺滑
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i].x + pts[i + 1].x) / 2;
    const midY = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function redraw() {
  if (!ctx || !canvas) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const s of strokes) drawStroke(s);
  if (drawing) drawStroke(drawing);
}

function pointFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
  };
}

function bindDrawing() {
  const start = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (drawing) return; // 同时按下第二根手指时不打断正在画的一笔
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
    drawing = { color, size, points: [pointFromEvent(e)] };
    redraw();
  };
  const move = (e) => {
    if (!drawing) return;
    e.preventDefault();
    const p = pointFromEvent(e);
    const last = drawing.points[drawing.points.length - 1];
    // 距离太近的点跳过，减少无效点
    if (Math.hypot(p.x - last.x, p.y - last.y) < 0.002) return;
    drawing.points.push(p);
    redraw();
  };
  const end = (e) => {
    if (!drawing) return;
    e.preventDefault();
    const stroke = drawing;
    drawing = null;
    strokes.push(stroke);
    redraw();
    updateToolButtons();
  };
  canvas.addEventListener('pointerdown', start);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', (e) => { if (drawing) end(e); });
}

function updateToolButtons() {
  const undoBtn = $('#sketchUndo');
  const clearBtn = $('#sketchClear');
  const saveBtn = $('#sketchSave');
  const has = strokes.length > 0;
  if (undoBtn) undoBtn.disabled = !has;
  if (clearBtn) clearBtn.disabled = !has;
  if (saveBtn) saveBtn.disabled = !has;
}

function undo() {
  if (!strokes.length) return;
  strokes.pop();
  redraw();
  updateToolButtons();
}

async function clearBoard() {
  if (!strokes.length) return;
  const ok = await confirmDialog({
    title: '清空这张画？',
    message: '还没保存的涂鸦会消失。',
    confirmText: '清空',
  });
  if (!ok) return;
  strokes = [];
  drawing = null;
  redraw();
  updateToolButtons();
  toast('已清空');
}

function canvasToBlob() {
  return new Promise((resolve, reject) => {
    try {
      // 导出时铺一层纸底色：保存出来的 PNG 在相册或别的应用里打开不会是透明底
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      const octx = out.getContext('2d');
      if (!octx) throw new Error('生成图片失败');
      octx.fillStyle = '#fffdf6';
      octx.fillRect(0, 0, out.width, out.height);
      octx.drawImage(canvas, 0, 0);
      out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('生成图片失败'))), 'image/png');
    } catch (err) {
      reject(err);
    }
  });
}

async function saveSketch() {
  if (!canvas || !ctx || !strokes.length) {
    toast('先画点什么再保存');
    return;
  }
  const btn = $('#sketchSave');
  btn.disabled = true;
  try {
    const blob = await canvasToBlob();
    const now = Date.now();
    const item = {
      id: uid(),
      name: `涂鸦 ${fmtDate(now).replace(/:/g, '点')}`,
      mime: 'image/png',
      size: blob.size,
      createdAt: now,
      width: canvas.width,
      height: canvas.height,
      blob,
    };
    await db.put('sketches', item);
    items.unshift(item);
    strokes = [];
    redraw();
    updateToolButtons();
    renderList();
    toast('已存到本机', { label: '看看', onClick: () => $('#sketchList')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) });
  } catch (err) {
    console.error(err);
    toast('保存失败，请重试');
  } finally {
    updateToolButtons();
  }
}

/* ============================================================
   已保存的涂鸦
   ============================================================ */

function renderList() {
  const listEl = $('#sketchList');
  const emptyEl = $('#sketchEmpty');
  if (!listEl) return;
  for (const url of thumbUrls) URL.revokeObjectURL(url);
  thumbUrls = [];

  if (!items.length) {
    listEl.innerHTML = '';
    if (emptyEl) emptyEl.hidden = false;
    return;
  }
  if (emptyEl) emptyEl.hidden = true;
  listEl.innerHTML = items.map((it) => {
    const url = URL.createObjectURL(it.blob);
    thumbUrls.push(url);
    return `<div class="sketch-item" data-id="${esc(it.id)}">
        <img class="sketch-thumb" src="${url}" alt="${esc(it.name)}" loading="lazy">
        <div class="sketch-info">
          <p class="sketch-name">${esc(it.name)}</p>
          <p class="sketch-meta">${fmtSize(it.size)} · ${fmtDate(it.createdAt)}</p>
        </div>
        <button class="icon-btn sm" type="button" data-act="export" title="导出图片" aria-label="导出 ${esc(it.name)}">${svg('download')}</button>
        <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除 ${esc(it.name)}">${svg('trash')}</button>
      </div>`;
  }).join('');
}

async function onListClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const wrap = btn.closest('.sketch-item');
  if (!wrap) return;
  const item = items.find((x) => x.id === wrap.dataset.id);
  if (!item) return;

  if (btn.dataset.act === 'export') {
    try {
      const result = await shareOrDownload(item.blob, `${safeFileName(item.name)}.png`, item.name);
      if (result === 'shared') toast('已打开分享');
      else if (result === 'downloaded') toast('已导出图片');
    } catch (err) {
      console.error(err);
      toast('导出失败');
    }
    return;
  }
  if (btn.dataset.act === 'delete') {
    const ok = await confirmDialog({
      title: '删除这张涂鸦？',
      message: `“${item.name}”删除后无法恢复。`,
      confirmText: '删除',
    });
    if (!ok) return;
    try {
      await db.del('sketches', item.id);
    } catch (err) {
      console.error(err);
      toast('删除失败，请重试');
      return;
    }
    items = items.filter((x) => x.id !== item.id);
    renderList();
    toast('已删除');
  }
}
