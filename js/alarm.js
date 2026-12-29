// 闹钟：添加 / 开关 / 删除闹钟；到点响铃（Web Audio 现场合成提示音 + 震动）并弹出提醒层。
// 说明：纯网页实现，只有蓝皮本打开着（页面在前台，或在浏览器标签里）时才会响。

import { $, $$, esc, svg, uid, toast, confirmDialog } from './util.js';
import * as db from './db.js';

const DAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 按周一到周日排列
export const SNOOZE_MS = 5 * 60 * 1000;
export const GRACE_MS = 10 * 60 * 1000; // 超过这么久没响成（比如页面被关掉），就不再补响

let alarms = []; // [{ id, time:'HH:MM', label, days:[0..6]|[], enabled, nextAt, createdAt }]
let snooze = null; // 稍后提醒：{ alarmId, at }
let ringing = null; // 正在响的闹钟
let pending = []; // 同一时刻到点、排队等着响的闹钟
let selectedDays = [0, 1, 2, 3, 4, 5, 6]; // 表单里选中的星期，默认每天
let tickTimer = 0;
let ringTimer = 0;
let audioCtx = null;
let clockTimer = 0;

const pad2 = (n) => String(n).padStart(2, '0');

/* ============================================================
   纯函数：解析时间、算下一次、生成说明文字
   ============================================================ */

/** 'HH:MM' → { h, min }；不合法返回 null */
export function parseHM(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min };
}

/**
 * 从 now 之后找下一次该响的时间戳。
 * days 为空（或不是数组）= 只响一次：下一个 HH:MM 就行；
 * days 有值 = 只在这些星期几响。
 */
export function nextOccurrence(time, days, now = Date.now()) {
  const hm = parseHM(time);
  if (!hm) return 0;
  const base = new Date(now);
  const pick = Array.isArray(days) ? days.filter((d) => d >= 0 && d <= 6) : [];
  for (let offset = 0; offset <= 7; offset++) {
    const c = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hm.h, hm.min, 0, 0);
    if (c.getTime() <= now) continue;
    if (!pick.length || pick.includes(c.getDay())) return c.getTime();
  }
  return 0;
}

/** 重复方式的中文说明：仅一次 / 每天 / 工作日 / 周末 / 周一、周三 */
export function repeatText(days) {
  const set = new Set(Array.isArray(days) ? days.filter((d) => d >= 0 && d <= 6) : []);
  if (!set.size) return '仅一次';
  if (set.size === 7) return '每天';
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return '工作日';
  if (set.size === 2 && set.has(0) && set.has(6)) return '周末';
  return DAY_ORDER.filter((d) => set.has(d)).map((d) => `周${DAY_NAMES[d]}`).join('、');
}

/** 下一次响铃的中文说明：今天 07:00 响 / 明天 07:00 响 / 周三 07:00 响 / 1月3日 07:00 响 */
export function nextText(nextAt, now = Date.now()) {
  if (!nextAt) return '';
  const d = new Date(nextAt);
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86400000);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  let day;
  if (diffDays === 0) day = '今天';
  else if (diffDays === 1) day = '明天';
  else if (diffDays === 2) day = '后天';
  else if (diffDays > 2 && diffDays < 7) day = `周${DAY_NAMES[d.getDay()]}`;
  else day = `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${day} ${hm} 响`;
}

/* ============================================================
   初始化
   ============================================================ */

export async function initAlarm() {
  renderDayChips();

  $('#alarmForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addAlarm();
  });
  $('#alarmDays').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-day]');
    if (!chip) return;
    ensureAudio();
    const day = Number(chip.dataset.day);
    if (selectedDays.includes(day)) selectedDays = selectedDays.filter((d) => d !== day);
    else selectedDays = selectedDays.concat(day).sort((a, b) => a - b);
    renderDayChips();
  });
  $('#alarmPresets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    ensureAudio();
    selectedDays = presetDays(btn.dataset.preset);
    renderDayChips();
  });
  $('#alarmList').addEventListener('click', onListClick);
  $('#alarmStop').addEventListener('click', () => stopRinging(false));
  $('#alarmSnooze').addEventListener('click', () => stopRinging(true));

  // 任何一次点按都顺手把音频解锁，这样到点自动响铃时不会被浏览器拦下
  document.addEventListener('pointerdown', ensureAudio, { once: true, capture: true });

  try {
    alarms = await db.all('alarms');
  } catch (err) {
    console.error(err);
    toast('读取闹钟失败');
    alarms = [];
  }
  repairOnLoad();
  renderAlarms();
  updateClock();

  tick();
  tickTimer = setInterval(tick, 1000);
  clockTimer = setInterval(updateClock, 1000);

  // 页面被切回前台时马上检查一次（后台标签页的定时器可能被浏览器放慢）
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tick();
  });
}

function presetDays(preset) {
  if (preset === 'all') return [0, 1, 2, 3, 4, 5, 6];
  if (preset === 'work') return [1, 2, 3, 4, 5];
  if (preset === 'weekend') return [0, 6];
  return [];
}

/** 启动时整理：关掉错过的“仅一次”闹钟，把错过的重复闹钟推到下一次（不补响） */
function repairOnLoad() {
  const now = Date.now();
  let changed = false;
  for (const item of alarms) {
    if (!item.enabled) continue;
    if (!item.nextAt || !parseHM(item.time)) {
      item.enabled = false;
      item.nextAt = 0;
      changed = true;
    } else if (item.nextAt <= now) {
      if (Array.isArray(item.days) && item.days.length) {
        item.nextAt = nextOccurrence(item.time, item.days, now);
      } else {
        item.enabled = false;
        item.nextAt = 0;
      }
      changed = true;
      saveQuiet(item);
    }
  }
  if (changed) renderAlarms();
}

/* ============================================================
   界面
   ============================================================ */

function renderDayChips() {
  const box = $('#alarmDays');
  if (!box) return;
  box.innerHTML = DAY_ORDER.map((d) => `<button class="day-chip${selectedDays.includes(d) ? ' is-active' : ''}" type="button" data-day="${d}" aria-pressed="${selectedDays.includes(d) ? 'true' : 'false'}" aria-label="周${DAY_NAMES[d]}">${DAY_NAMES[d]}</button>`).join('');
  $$('#alarmPresets [data-preset]').forEach((btn) => {
    btn.classList.toggle('is-active', sameDays(presetDays(btn.dataset.preset), selectedDays));
  });
}

function sameDays(a, b) {
  if (a.length !== b.length) return false;
  const sorted = b.slice().sort((x, y) => x - y);
  return a.every((v, i) => v === sorted[i]);
}

function sortedAlarms() {
  return alarms.slice().sort((a, b) => {
    if (!!a.enabled !== !!b.enabled) return a.enabled ? -1 : 1;
    if (a.time !== b.time) return a.time < b.time ? -1 : 1;
    return a.createdAt - b.createdAt;
  });
}

function renderAlarms() {
  const listEl = $('#alarmList');
  const emptyEl = $('#alarmEmpty');
  if (!listEl) return;
  const rows = sortedAlarms();
  $('#alarmCount').textContent = rows.length ? `${rows.length} 个` : '';

  if (!rows.length) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  const now = Date.now();
  listEl.innerHTML = rows.map((a) => {
    const on = !!a.enabled;
    const repeat = repeatText(a.days);
    const desc = a.label ? `${esc(a.label)} · ${repeat}` : repeat;
    let sub;
    if (ringing && ringing.id === a.id) sub = '正在响…';
    else if (snooze && snooze.alarmId === a.id) sub = `稍后提醒：${nextText(snooze.at, now)}`;
    else if (!on) sub = '已关闭';
    else sub = nextText(a.nextAt, now);
    const cls = `alarm-item${on ? '' : ' is-off'}${ringing && ringing.id === a.id ? ' is-ringing' : ''}`;
    return `<div class="${cls}" data-id="${esc(a.id)}">
        <div class="alarm-info">
          <p class="alarm-time">${esc(a.time)}</p>
          <p class="alarm-desc">${desc}</p>
          <p class="alarm-next">${esc(sub)}</p>
        </div>
        <button class="switch" type="button" role="switch" data-act="toggle" aria-checked="${on ? 'true' : 'false'}" aria-label="${on ? '关闭' : '打开'} ${esc(a.time)} 的闹钟"><span></span></button>
        <button class="icon-btn sm danger" type="button" data-act="delete" aria-label="删除 ${esc(a.time)} 的闹钟" title="删除">${svg('trash')}</button>
      </div>`;
  }).join('');
}

function updateClock() {
  const el = $('#alarmNow');
  if (!el) return;
  const d = new Date();
  const text = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  if (el.textContent !== text) el.textContent = text;
}

/* ============================================================
   增删改
   ============================================================ */

async function addAlarm() {
  const timeEl = $('#alarmTime');
  const labelEl = $('#alarmLabel');
  const errEl = $('#alarmError');
  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = !msg;
  };
  showError('');

  const time = String(timeEl.value || '').slice(0, 5);
  if (!parseHM(time)) {
    showError('请先选择闹钟时间。');
    timeEl.focus();
    return;
  }
  ensureAudio();
  const now = Date.now();
  const days = selectedDays.slice().sort((a, b) => a - b);
  const item = {
    id: uid(),
    time,
    label: labelEl.value.trim().slice(0, 20),
    days,
    enabled: true,
    createdAt: now,
    nextAt: nextOccurrence(time, days, now),
  };
  try {
    await db.put('alarms', item);
  } catch (err) {
    console.error(err);
    showError('保存失败，请重试。');
    return;
  }
  alarms.push(item);
  labelEl.value = '';
  renderAlarms();
  toast(`已添加闹钟，${nextText(item.nextAt)}`);
}

function onListClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const wrap = btn.closest('.alarm-item');
  if (!wrap) return;
  const item = alarms.find((a) => a.id === wrap.dataset.id);
  if (!item) return;
  if (btn.dataset.act === 'toggle') toggleAlarm(item);
  else if (btn.dataset.act === 'delete') deleteAlarm(item);
}

async function toggleAlarm(item) {
  const on = !item.enabled;
  const before = { enabled: item.enabled, nextAt: item.nextAt };
  item.enabled = on;
  item.nextAt = on ? nextOccurrence(item.time, item.days, Date.now()) : 0;
  try {
    await db.put('alarms', item);
  } catch (err) {
    console.error(err);
    item.enabled = before.enabled;
    item.nextAt = before.nextAt;
    toast('操作失败，请重试');
    return;
  }
  if (on) ensureAudio();
  if (!on && snooze && snooze.alarmId === item.id) snooze = null;
  renderAlarms();
  toast(on ? `已打开，${nextText(item.nextAt)}` : '已关闭');
}

async function deleteAlarm(item) {
  const ok = await confirmDialog({
    title: `删除 ${item.time} 的闹钟？`,
    message: item.label ? `“${item.label}”删除后无法恢复。` : '删除后无法恢复。',
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('alarms', item.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  alarms = alarms.filter((a) => a.id !== item.id);
  if (snooze && snooze.alarmId === item.id) snooze = null;
  pending = pending.filter((a) => a.id !== item.id);
  renderAlarms();
  toast('已删除');
}

function saveQuiet(item) {
  db.put('alarms', item).catch((err) => console.error('保存闹钟状态失败', err));
}

/* ============================================================
   到点响铃
   ============================================================ */

/** 每秒钟调用：检查有没有到点的闹钟 / 稍后提醒 */
export function tick(now = Date.now()) {
  if (ringing) return withPending();

  // 稍后提醒到点了
  if (snooze && now >= snooze.at) {
    const item = alarms.find((a) => a.id === snooze.alarmId);
    snooze = null;
    renderAlarms();
    // 稍后提醒是用户刚刚点出来的：就算“仅一次”的闹钟已经自动关闭，也要再响这一次
    // （期间手动关掉或删掉闹钟时，snooze 已被清掉，这里就不会响）
    if (item) {
      startRinging(item);
      return;
    }
  }

  let changed = false;
  for (const item of alarms) {
    if (!item.enabled || !item.nextAt || now < item.nextAt) continue;
    const late = now - item.nextAt;
    // 先把这一次记过去：仅一次的直接关掉，重复的算出下一次
    if (Array.isArray(item.days) && item.days.length) {
      item.nextAt = nextOccurrence(item.time, item.days, now);
      if (!item.nextAt) {
        item.enabled = false;
      }
    } else {
      item.enabled = false;
      item.nextAt = 0;
    }
    changed = true;
    saveQuiet(item);
    if (late <= GRACE_MS) pending.push(item);
  }
  if (changed) renderAlarms();
  withPending();
}

function withPending() {
  if (ringing || !pending.length) return;
  startRinging(pending.shift());
}

function startRinging(item) {
  ringing = item;
  ensureAudio();
  showRingUi(item);
  startRingSound();
  startVibrate();
  renderAlarms();
}

function showRingUi(item) {
  const box = $('#alarmRing');
  if (!box) return;
  $('#alarmRingTime').textContent = item.time;
  $('#alarmRingLabel').textContent = item.label || '闹钟时间到了';
  box.hidden = false;
  const stopBtn = $('#alarmStop');
  if (stopBtn) stopBtn.focus();
}

function hideRingUi() {
  const box = $('#alarmRing');
  if (box) box.hidden = true;
}

function stopRinging(useSnooze) {
  if (!ringing) return;
  const item = ringing;
  ringing = null;
  stopRingSound();
  stopVibrate();
  hideRingUi();
  if (useSnooze) {
    snooze = { alarmId: item.id, at: Date.now() + SNOOZE_MS };
    toast('好，5 分钟后再响');
  }
  renderAlarms();
  withPending();
}

/** 导出给测试用：当前是否正在响、正在响的是哪个闹钟 */
export function ringingState() {
  return ringing ? { id: ringing.id, time: ringing.time, label: ringing.label } : null;
}

/* ---------- 声音（Web Audio 合成，不需要音频文件） ---------- */

function ensureAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!audioCtx) {
    try {
      audioCtx = new AC();
    } catch (_) {
      audioCtx = null;
      return null;
    }
  }
  if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function beep(ctx, startAt, freq, dur, peak) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.02);
  gain.gain.setValueAtTime(peak, startAt + Math.max(0.03, dur - 0.04));
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.03);
}

function ringPattern() {
  const ctx = ensureAudio();
  if (!ctx) return;
  const t = ctx.currentTime + 0.05;
  // 两轮“嘀嘀嘀—嘀嘀嘀”，像小闹钟
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 3; i++) {
      const at = t + round * 0.9 + i * 0.26;
      beep(ctx, at, 1046.5, 0.13, 0.32);
      beep(ctx, at + 0.11, 1318.5, 0.13, 0.32);
    }
  }
}

function startRingSound() {
  stopRingSound();
  ringPattern();
  ringTimer = setInterval(ringPattern, 2000);
}

function stopRingSound() {
  if (ringTimer) clearInterval(ringTimer);
  ringTimer = 0;
}

/* ---------- 震动 ---------- */

function startVibrate() {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate([500, 300, 500, 300, 700, 600]);
  } catch (_) { /* 忽略 */ }
}

function stopVibrate() {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(0);
  } catch (_) { /* 忽略 */ }
}
