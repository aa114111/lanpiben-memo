// 记账本：记收入/支出，按月汇总；金额以“分”为单位存整数，避免小数误差。

import { $, $$, esc, svg, uid, toast, confirmDialog } from './util.js';
import * as db from './db.js';

const CATEGORIES = {
  expense: ['餐饮', '交通', '购物', '居家', '娱乐', '医疗', '学习', '其他'],
  income: ['工资', '奖金', '报销', '理财', '红包', '其他'],
};

let records = []; // [{ id, type:'expense'|'income', cents, category, note, date:'YYYY-MM-DD', createdAt }]
let type = 'expense';
let category = CATEGORIES.expense[0];
let view = { y: new Date().getFullYear(), m: new Date().getMonth() }; // 正在查看的月份

const pad2 = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/** 123456 → "¥1,234.56" */
export function fmtMoney(cents) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const yuan = Math.floor(abs / 100);
  const fen = pad2(abs % 100);
  const grouped = String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}¥${grouped}.${fen}`;
}

/** "12.5" → 1250；不合法返回 null */
export function parseAmount(text) {
  const s = String(text || '').trim().replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const [a, b = ''] = s.split('.');
  const cents = Number(a) * 100 + Number((b + '00').slice(0, 2));
  return cents > 0 ? cents : null;
}

export async function initLedger() {
  $('#ledgerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addRecord();
  });
  $('#ledgerType').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-type]');
    if (!btn) return;
    setType(btn.dataset.type);
  });
  $('#ledgerCats').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    category = btn.dataset.cat;
    renderCats();
  });
  $('#ledgerPrev').addEventListener('click', () => shiftMonth(-1));
  $('#ledgerNext').addEventListener('click', () => shiftMonth(1));
  $('#ledgerList').addEventListener('click', onListClick);

  $('#ledgerDate').value = todayStr();

  try {
    records = await db.all('ledger');
  } catch (err) {
    console.error(err);
    toast('读取账目失败');
    records = [];
  }
  renderCats();
  renderLedger();
}

function setType(next) {
  if (!CATEGORIES[next]) return;
  type = next;
  category = CATEGORIES[type][0];
  renderCats();
}

function renderCats() {
  $$('#ledgerType [data-type]').forEach((btn) => {
    const on = btn.dataset.type === type;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#ledgerCats').innerHTML = CATEGORIES[type].map((c) => `<button class="cat-chip${c === category ? ' is-active' : ''}" type="button" data-cat="${esc(c)}" aria-pressed="${c === category ? 'true' : 'false'}">${esc(c)}</button>`).join('');
}

function shiftMonth(delta) {
  const d = new Date(view.y, view.m + delta, 1);
  view = { y: d.getFullYear(), m: d.getMonth() };
  renderLedger();
}

function monthPrefix() {
  return `${view.y}-${pad2(view.m + 1)}`;
}

function renderLedger() {
  const prefix = monthPrefix();
  const rows = records
    .filter((r) => String(r.date || '').startsWith(prefix))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.createdAt - a.createdAt));

  let out = 0;
  let inc = 0;
  for (const r of rows) {
    if (r.type === 'income') inc += r.cents;
    else out += r.cents;
  }

  $('#ledgerMonth').textContent = `${view.y}年${view.m + 1}月`;
  $('#ledgerOut').textContent = fmtMoney(out);
  $('#ledgerIn').textContent = fmtMoney(inc);
  const net = inc - out;
  const netEl = $('#ledgerNet');
  netEl.textContent = fmtMoney(net);
  netEl.classList.toggle('is-neg', net < 0);
  $('#ledgerCount').textContent = rows.length ? `${rows.length} 笔` : '';

  const listEl = $('#ledgerList');
  const emptyEl = $('#ledgerEmpty');
  if (!rows.length) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    $('#ledgerEmptyText').textContent = `${view.y}年${view.m + 1}月还没有账目。`;
    return;
  }
  emptyEl.hidden = true;
  listEl.innerHTML = rows.map((r) => {
    const day = String(r.date || '').slice(5);
    const sign = r.type === 'income' ? '+' : '−';
    return `<div class="ledger-item" data-id="${esc(r.id)}">
        <span class="ledger-day">${esc(day)}</span>
        <span class="cat-tag">${esc(r.category || '其他')}</span>
        <span class="ledger-note">${esc(r.note || (r.type === 'income' ? '收入' : '支出'))}</span>
        <span class="ledger-val ${r.type === 'income' ? 'is-in' : 'is-out'}">${sign}${fmtMoney(r.cents)}</span>
        <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除这笔账目">${svg('trash')}</button>
      </div>`;
  }).join('');
}

async function addRecord() {
  const amountEl = $('#ledgerAmount');
  const errEl = $('#ledgerError');
  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = !msg;
  };
  showError('');

  const cents = parseAmount(amountEl.value);
  if (!cents) {
    showError('请输入正确的金额，比如 12 或 12.5（最多两位小数）。');
    amountEl.focus();
    return;
  }
  const date = $('#ledgerDate').value || todayStr();
  const note = $('#ledgerNote').value.trim();

  const record = {
    id: uid(),
    type,
    cents,
    category,
    note,
    date,
    createdAt: Date.now(),
  };
  try {
    await db.put('ledger', record);
  } catch (err) {
    console.error(err);
    showError('保存失败，请重试。');
    return;
  }
  records.push(record);
  amountEl.value = '';
  $('#ledgerNote').value = '';

  // 记的日期不在当前查看的月份时，自动跳到那个月，方便看到刚记的一笔
  const [y, m] = date.split('-').map(Number);
  if (y && m) view = { y, m: m - 1 };

  renderLedger();
  toast(type === 'income' ? `已记收入 ${fmtMoney(cents)}` : `已记支出 ${fmtMoney(cents)}`);
}

async function onListClick(e) {
  const btn = e.target.closest('[data-act="delete"]');
  if (!btn) return;
  const wrap = btn.closest('.ledger-item');
  if (!wrap) return;
  const record = records.find((r) => r.id === wrap.dataset.id);
  if (!record) return;
  const ok = await confirmDialog({
    title: '删除这笔账目？',
    message: `${record.date} ${record.category || ''} ${fmtMoney(record.cents)}${record.note ? `（${record.note}）` : ''}，删除后无法恢复。`,
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('ledger', record.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  records = records.filter((r) => r.id !== record.id);
  renderLedger();
  toast('已删除');
}
