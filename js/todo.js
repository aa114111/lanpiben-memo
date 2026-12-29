// 待办清单：添加、勾选完成、置顶、修改、删除；数据全部在本机。
// 待办可以由便签转来：记录 sourceNoteId / sourceTitle，能跳回原便签；原便签被删后会标明“已删除”。

import { $, esc, svg, uid, fmtDate, toast, confirmDialog, promptDialog } from './util.js';
import * as db from './db.js';

export const TODO_TEXT_MAX = 120;
const NOTE_TODO_LIMIT = 50;

let todos = []; // [{ id, text, done, pinned, createdAt, doneAt, sourceNoteId?, sourceTitle? }]
let onOpenNote = null; // (noteId) => Promise<boolean> | boolean
let getNoteTitle = null; // (noteId) => string | null（null 表示便签已删除）

export async function initTodo(options = {}) {
  onOpenNote = typeof options.openNote === 'function' ? options.openNote : null;
  getNoteTitle = typeof options.getNoteTitle === 'function' ? options.getNoteTitle : null;
  $('#todoForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addTodo();
  });
  $('#todoList').addEventListener('click', onListClick);
  $('#todoClearDone').addEventListener('click', clearDone);

  try {
    todos = await db.all('todos');
  } catch (err) {
    console.error(err);
    toast('读取待办失败');
    todos = [];
  }
  renderTodos();
}

function sortedTodos() {
  return todos.slice().sort((a, b) => {
    // 未完成在前；置顶在前；其余按创建时间从新到旧
    if (!!a.done !== !!b.done) return a.done ? 1 : -1;
    if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
    return b.createdAt - a.createdAt;
  });
}

/** 供便签模块在便签被删除、恢复、改名后调用：重新渲染待办，让“来自便签”标记保持最新 */
export function refreshTodos() {
  renderTodos();
}

function renderTodos() {
  const listEl = $('#todoList');
  const emptyEl = $('#todoEmpty');
  const sorted = sortedTodos();

  const left = todos.filter((t) => !t.done).length;
  $('#todoSummary').textContent = todos.length
    ? `还剩 ${left} 件 · 已完成 ${todos.length - left} 件`
    : '';
  $('#todoClearDone').hidden = !todos.some((t) => t.done);

  if (!todos.length) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;
  listEl.innerHTML = sorted.map((t) => {
    const src = sourceInfo(t);
    const when = t.done && t.doneAt ? `完成于 ${fmtDate(t.doneAt)}` : fmtDate(t.createdAt);
    const from = src ? `来自便签${src.title ? `《${esc(src.title)}》` : ''}${src.missing ? '（已删除）' : ''}` : '';
    const meta = `${when}${t.pinned ? ' · 置顶' : ''}${from ? ` · ${from}` : ''}`;
    const sourceBtn = src && !src.missing
      ? `<button class="icon-btn sm todo-source" type="button" data-act="fromNote" title="打开来源便签${src.title ? `：${esc(src.title)}` : ''}" aria-label="打开来源便签${src.title ? `：${esc(src.title)}` : ''}">${svg('paper')}</button>`
      : '';
    return `<div class="todo-item${t.done ? ' is-done' : ''}${t.pinned ? ' is-pinned' : ''}${src ? ' has-source' : ''}" data-id="${esc(t.id)}">
      <button class="todo-check" type="button" data-act="toggle" role="checkbox" aria-checked="${t.done ? 'true' : 'false'}" aria-label="${t.done ? '标记为未完成' : '标记为已完成'}：${esc(t.text)}">${svg('check')}</button>
      <button class="todo-text" type="button" data-act="edit" title="点一下修改" aria-label="修改待办：${esc(t.text)}">
        <span class="todo-label">${esc(t.text)}</span>
        <span class="todo-meta">${meta}</span>
      </button>
      ${sourceBtn}
      <button class="icon-btn sm${t.pinned ? ' is-on' : ''}" type="button" data-act="pin" aria-pressed="${t.pinned ? 'true' : 'false'}" title="${t.pinned ? '取消置顶' : '置顶'}" aria-label="${t.pinned ? '取消置顶' : '置顶'}：${esc(t.text)}">${svg('pin')}</button>
      <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除待办：${esc(t.text)}">${svg('trash')}</button>
    </div>`;
  }).join('');
}

/** 一条待办的来源便签信息；没有来源返回 null。能拿到实时便签列表时以实时标题为准。 */
function sourceInfo(t) {
  if (!t || !t.sourceNoteId) return null;
  let title = String(t.sourceTitle || '').trim();
  let missing = false;
  if (getNoteTitle) {
    const live = getNoteTitle(t.sourceNoteId);
    if (live === null || live === undefined) missing = true;
    else title = String(live).trim();
  }
  return { id: t.sourceNoteId, title, missing };
}

/* ============================================================
   便签 → 待办
   ============================================================ */

/** 把便签的正文按行拆成待办文字：去掉列表符号（-、*、•、1. 、1、 、[ ]），去空行、去重，最多 50 条 / 每条 120 字。正文为空时用标题。 */
export function todosFromNote(title, body) {
  const lines = String(body || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•·]+|\d+\s*[.、)）]|\[[ xX]?\])\s*/, '').trim())
    .filter(Boolean);
  const source = lines.length ? lines : [String(title || '').trim()].filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const raw of source) {
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, TODO_TEXT_MAX).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= NOTE_TODO_LIMIT) break;
  }
  return out;
}

/** 把便签内容写成待办并入库。同一条便签里已经转过的同样文字会跳过。返回 { added, skipped }。 */
export async function addTodosFromNote(title, body, noteId = null) {
  const texts = todosFromNote(title, body);
  const now = Date.now();
  const sourceTitle = String(title || '').trim();
  const fresh = [];
  let skipped = 0;
  for (const text of texts) {
    // 旧待办没有 sourceNoteId；只有同来源（同一条便签，或都是手动添加）才算重复
    const dup = todos.some((t) => t.text === text
      && (noteId ? t.sourceNoteId === noteId : !t.sourceNoteId));
    if (dup) { skipped++; continue; }
    fresh.push({
      id: uid(),
      text,
      done: false,
      pinned: false,
      // 让先出现的行排在前面（列表按创建时间从新到旧排）
      createdAt: now - fresh.length,
      doneAt: 0,
      sourceNoteId: noteId || null,
      sourceTitle,
    });
  }
  if (!fresh.length) return { added: 0, skipped };
  try {
    for (const item of fresh) {
      await db.put('todos', item);
      todos.push(item);
    }
  } catch (err) {
    console.error(err);
    // 可能已经写入了前面几条，重新读一遍数据库保证界面和库里一致
    try { todos = await db.all('todos'); } catch (_) { /* 忽略 */ }
    renderTodos();
    throw err;
  }
  renderTodos();
  return { added: fresh.length, skipped };
}

async function openSourceNote(item) {
  if (!item.sourceNoteId) return;
  if (!onOpenNote) {
    toast('无法打开来源便签');
    return;
  }
  let ok = false;
  try {
    ok = await onOpenNote(item.sourceNoteId);
  } catch (err) {
    console.error(err);
  }
  if (!ok) toast('原便签已经删除，无法打开');
}

async function addTodo() {
  const input = $('#todoInput');
  const text = input.value.trim();
  if (!text) {
    input.focus();
    return;
  }
  const item = { id: uid(), text, done: false, pinned: false, createdAt: Date.now(), doneAt: 0 };
  try {
    await db.put('todos', item);
  } catch (err) {
    console.error(err);
    toast('保存失败，请重试');
    return;
  }
  todos.push(item);
  input.value = '';
  input.focus();
  renderTodos();
}

function onListClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const wrap = btn.closest('.todo-item');
  if (!wrap) return;
  const item = todos.find((t) => t.id === wrap.dataset.id);
  if (!item) return;

  switch (btn.dataset.act) {
    case 'toggle': toggleTodo(item); break;
    case 'pin': pinTodo(item); break;
    case 'edit': editTodo(item); break;
    case 'delete': deleteTodo(item); break;
    case 'fromNote': openSourceNote(item); break;
    default: break;
  }
}

async function toggleTodo(item) {
  item.done = !item.done;
  item.doneAt = item.done ? Date.now() : 0;
  try {
    await db.put('todos', item);
  } catch (err) {
    console.error(err);
    item.done = !item.done;
    item.doneAt = item.done ? Date.now() : 0;
    toast('操作失败，请重试');
    return;
  }
  renderTodos();
  if (item.done) toast('已完成', { label: '撤销', onClick: () => toggleTodo(item) });
}

async function pinTodo(item) {
  item.pinned = !item.pinned;
  try {
    await db.put('todos', item);
  } catch (err) {
    console.error(err);
    item.pinned = !item.pinned;
    toast('操作失败，请重试');
    return;
  }
  renderTodos();
  toast(item.pinned ? '已置顶' : '已取消置顶');
}

async function editTodo(item) {
  const text = await promptDialog({
    title: '修改待办',
    value: item.text,
    placeholder: '要做的事',
    maxLength: 120,
  });
  if (!text || text === item.text) return;
  const old = item.text;
  item.text = text;
  try {
    await db.put('todos', item);
  } catch (err) {
    console.error(err);
    item.text = old;
    toast('保存失败，请重试');
    return;
  }
  renderTodos();
  toast('已修改');
}

async function deleteTodo(item) {
  const ok = await confirmDialog({
    title: '删除这条待办？',
    message: `“${item.text}”删除后无法恢复。`,
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('todos', item.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  todos = todos.filter((t) => t.id !== item.id);
  renderTodos();
  toast('已删除');
}

async function clearDone() {
  const doneItems = todos.filter((t) => t.done);
  if (!doneItems.length) return;
  const ok = await confirmDialog({
    title: `清除 ${doneItems.length} 条已完成的待办？`,
    message: '清除后无法恢复。',
    confirmText: '清除',
  });
  if (!ok) return;
  try {
    for (const t of doneItems) await db.del('todos', t.id);
  } catch (err) {
    console.error(err);
    toast('清除失败，请重试');
    return;
  }
  todos = todos.filter((t) => !t.done);
  renderTodos();
  toast('已清除');
}
