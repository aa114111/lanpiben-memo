// 倒数日 / 纪念日：记下重要日子，显示还有多少天或已经过去多少天。

import { $, esc, svg, uid, toast, confirmDialog } from './util.js';
import * as db from './db.js';

let days = []; // [{ id, title, date:'YYYY-MM-DD', createdAt }]

const pad2 = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

/** 某年的“m 月 d 日”；平年没有 2 月 29 日时按 2 月 28 日算 */
function occurrenceInYear(y, m, d) {
  const lastDay = new Date(y, m, 0).getDate();
  return new Date(y, m - 1, Math.min(d, lastDay));
}

/**
 * 目标日期距今天多少天：正数=还有，0=今天，负数=已过去。
 * repeat=true 表示每年重复（生日、纪念日）：总是返回距离下一次（今年或明年）的天数，不会为负。
 */
export function daysFromToday(dateStr, now = new Date(), repeat = false) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [y, m, d] = parts;
  const target = new Date(y, m - 1, d);
  if (target.getFullYear() !== y || target.getMonth() !== m - 1 || target.getDate() !== d) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (repeat) {
    let next = occurrenceInYear(today.getFullYear(), m, d);
    if (next.getTime() < today.getTime()) next = occurrenceInYear(today.getFullYear() + 1, m, d);
    return Math.round((next.getTime() - today.getTime()) / 86400000);
  }
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function dateText(dateStr, repeat) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (repeat) return `每年${m}月${d}日`;
  const dt = new Date(y, m - 1, d);
  const now = new Date();
  const year = y === now.getFullYear() ? '' : `${y}年`;
  return `${year}${m}月${d}日 · 星期${WEEK[dt.getDay()]}`;
}

export async function initDays() {
  $('#daysForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addDay();
  });
  $('#daysList').addEventListener('click', onListClick);
  $('#dayDate').value = todayStr();

  try {
    days = await db.all('countdowns');
  } catch (err) {
    console.error(err);
    toast('读取倒数日失败');
    days = [];
  }
  renderDays();
}

function sortedDays() {
  const now = new Date();
  return days.map((item) => ({ item, diff: daysFromToday(item.date, now, !!item.repeat) }))
    .filter((x) => x.diff !== null)
    .sort((a, b) => {
      // 未来的排在前面（越近越前），过去的排在后面（越近越前）
      const fa = a.diff >= 0;
      const fb = b.diff >= 0;
      if (fa !== fb) return fa ? -1 : 1;
      return fa ? a.diff - b.diff : b.diff - a.diff;
    });
}

function renderDays() {
  const listEl = $('#daysList');
  const emptyEl = $('#daysEmpty');
  const rows = sortedDays();

  if (!days.length) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  listEl.innerHTML = rows.map(({ item, diff }) => {
    const future = diff > 0;
    const today = diff === 0;
    const cls = today ? 'is-today' : future ? 'is-future' : 'is-past';
    const num = Math.abs(diff);
    const unit = today ? '今天' : future ? '天后' : '天前';
    return `<div class="day-card ${cls}" data-id="${esc(item.id)}">
        <div class="day-num"><strong>${today ? '就是' : num}</strong><span>${unit}</span></div>
        <div class="day-main">
          <h3 class="day-title">${esc(item.title)}${item.repeat ? '<span class="day-repeat">每年</span>' : ''}</h3>
          <p class="day-date">${esc(dateText(item.date, !!item.repeat))}</p>
          <p class="day-sub">${today ? '就是这一天' : future ? `还有 ${num} 天` : `已经过去 ${num} 天`}</p>
        </div>
        <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除 ${esc(item.title)}">${svg('trash')}</button>
      </div>`;
  }).join('');
}

async function addDay() {
  const titleEl = $('#dayTitle');
  const dateEl = $('#dayDate');
  const errEl = $('#daysError');
  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = !msg;
  };
  showError('');

  const title = titleEl.value.trim();
  const date = dateEl.value;
  const repeat = !!($('#dayRepeat') && $('#dayRepeat').checked);
  if (!title) {
    showError('给这个日子起个名字，比如“妈妈生日”。');
    titleEl.focus();
    return;
  }
  if (daysFromToday(date, new Date(), repeat) === null) {
    showError('请选择一个有效日期。');
    dateEl.focus();
    return;
  }
  const item = { id: uid(), title, date, repeat, createdAt: Date.now() };
  try {
    await db.put('countdowns', item);
  } catch (err) {
    console.error(err);
    showError('保存失败，请重试。');
    return;
  }
  days.push(item);
  titleEl.value = '';
  const repeatEl = $('#dayRepeat');
  if (repeatEl) repeatEl.checked = false;
  renderDays();
  const diff = daysFromToday(date, new Date(), repeat);
  toast(diff === 0 ? '已添加：就是今天' : `已添加：还有 ${diff} 天`);
}

async function onListClick(e) {
  const btn = e.target.closest('[data-act="delete"]');
  if (!btn) return;
  const wrap = btn.closest('.day-card');
  if (!wrap) return;
  const item = days.find((d) => d.id === wrap.dataset.id);
  if (!item) return;
  const ok = await confirmDialog({
    title: '删除这个日子？',
    message: `“${item.title}”删除后无法恢复。`,
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('countdowns', item.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  days = days.filter((d) => d.id !== item.id);
  renderDays();
  toast('已删除');
}
