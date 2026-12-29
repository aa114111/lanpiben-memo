// 便签：新建、编辑、置顶、搜索、删除；可以把便签按行转成待办，并记录来源便签。

import {
  $, $$, esc, svg, uid, fmtDate, toast, confirmDialog, shareOrDownload, safeFileName,
} from './util.js';
import * as db from './db.js';
import { addTodosFromNote, refreshTodos } from './todo.js';

let notes = []; // [{ id, title, body, pinned, createdAt, updatedAt }]
let query = '';
let editing = null; // { id|null, pinned:boolean, dirty:boolean, snapshot:string }
let goToTab = null; // (tab) => void，由 app.js 传入

const editor = () => $('#editor');

/** 便签的显示标题（无标题显示“无标题”）；找不到返回 null（已删除）。待办用它判断来源便签状态。 */
export function noteTitleById(id) {
  const note = notes.find((n) => n.id === id);
  if (!note) return null;
  return (note.title || '').trim() || '无标题';
}

/** 从待办跳回来源便签：切到便签分区并打开编辑页；便签不存在返回 false。 */
export async function openNoteById(id) {
  if (!id) return false;
  let note = notes.find((n) => n.id === id);
  if (!note) {
    // 列表里没有时再从数据库确认一次，避免列表还没加载完就误判为已删除
    try { note = await db.get('notes', id); } catch (_) { note = null; }
    if (!note) return false;
    notes.push(note);
    refreshTodos();
  }
  if (goToTab) goToTab('notes');
  renderNotes();
  openEditor(note);
  return true;
}

export async function initNotes(options = {}) {
  goToTab = typeof options.goToTab === 'function' ? options.goToTab : null;
  $('#newNoteBtn').addEventListener('click', () => openEditor(null));
  $('#noteSearch').addEventListener('input', (e) => {
    query = e.target.value.trim().toLowerCase();
    renderNotes();
  });
  $('#noteList').addEventListener('click', onListClick);

  $('#editorBack').addEventListener('click', closeEditor);
  $('#editorSave').addEventListener('click', saveEditor);
  $('#notePinToggle').addEventListener('click', togglePinInEditor);
  $('#noteDelete').addEventListener('click', deleteFromEditor);
  $('#noteExport').addEventListener('click', exportNote);
  $('#noteToTodo').addEventListener('click', convertToTodo);
  $('#noteTitle').addEventListener('input', markDirty);
  $('#noteBody').addEventListener('input', markDirty);
  // Ctrl/Cmd + Enter 保存
  editor().addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveEditor();
    }
  });

  try {
    notes = await db.all('notes');
  } catch (err) {
    console.error(err);
    toast('读取便签失败');
    notes = [];
  }
  renderNotes();
  refreshTodos();
}

function sortedNotes() {
  return notes.slice().sort((a, b) => {
    if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
    return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
  });
}

function matches(note) {
  if (!query) return true;
  return `${note.title || ''}\n${note.body || ''}`.toLowerCase().includes(query);
}

function renderNotes() {
  const listEl = $('#noteList');
  const emptyEl = $('#notesEmpty');
  const shown = sortedNotes().filter(matches);

  if (notes.length === 0) {
    emptyEl.hidden = false;
    $('#notesEmptyTitle').textContent = '还没有便签';
    $('#notesEmptyText').textContent = '点右上角“新建”，把想记的事写下来。';
    listEl.innerHTML = '';
    return;
  }
  if (shown.length === 0) {
    emptyEl.hidden = false;
    $('#notesEmptyTitle').textContent = '没有找到匹配的便签';
    $('#notesEmptyText').textContent = `换个关键词试试，或者清空搜索框。`;
    listEl.innerHTML = '';
    return;
  }
  emptyEl.hidden = true;

  listEl.innerHTML = shown.map((note) => {
    const title = note.title && note.title.trim() ? note.title.trim() : '无标题';
    const body = (note.body || '').replace(/\s+/g, ' ').trim();
    const chars = (note.body || '').replace(/\s/g, '').length;
    const hasTitle = note.title && note.title.trim();
    return `<article class="note-card${note.pinned ? ' is-pinned' : ''}" data-id="${esc(note.id)}">
      <button class="note-open" type="button" data-act="open" aria-label="打开便签：${esc(title)}">
        <div class="note-head">
          <h3 class="note-title${hasTitle ? '' : ' is-untitled'}">${esc(title)}</h3>
          ${note.pinned ? '<span class="pin-flag">置顶</span>' : ''}
        </div>
        ${body ? `<p class="note-preview">${esc(body)}</p>` : ''}
        <p class="note-meta">${esc(fmtDate(note.updatedAt || note.createdAt))} · ${chars} 字</p>
      </button>
      <div class="note-tools">
        <button class="icon-btn sm${note.pinned ? ' is-on' : ''}" type="button" data-act="pin" aria-pressed="${note.pinned ? 'true' : 'false'}" title="${note.pinned ? '取消置顶' : '置顶'}" aria-label="${note.pinned ? '取消置顶' : '置顶'}：${esc(title)}">${svg('pin')}</button>
        <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除便签：${esc(title)}">${svg('trash')}</button>
      </div>
    </article>`;
  }).join('');
}

function onListClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = btn.closest('.note-card');
  if (!card) return;
  const note = notes.find((n) => n.id === card.dataset.id);
  if (!note) return;

  if (btn.dataset.act === 'open') {
    openEditor(note);
  } else if (btn.dataset.act === 'pin') {
    togglePin(note);
  } else if (btn.dataset.act === 'delete') {
    removeNote(note);
  }
}

async function togglePin(note) {
  note.pinned = !note.pinned;
  try {
    await db.put('notes', note);
  } catch (err) {
    console.error(err);
    note.pinned = !note.pinned;
    toast('操作失败，请重试');
    return;
  }
  renderNotes();
  toast(note.pinned ? '已置顶' : '已取消置顶');
}

async function removeNote(note) {
  const label = (note.title || '').trim() || '这条便签';
  const ok = await confirmDialog({
    title: '删除这条便签？',
    message: `“${label}”删除后无法恢复。`,
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('notes', note.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  notes = notes.filter((n) => n.id !== note.id);
  renderNotes();
  refreshTodos();
  toast('已删除', { label: '撤销', onClick: restoreDeleted(note) });
}

/** 删除后的撤销：把原来的便签原样写回数据库和列表 */
function restoreDeleted(note) {
  return async () => {
    try {
      await db.put('notes', note);
    } catch (err) {
      console.error(err);
      toast('恢复失败，请重试');
      return;
    }
    if (!notes.some((n) => n.id === note.id)) notes.push(note);
    renderNotes();
    refreshTodos();
    toast('已恢复便签');
  };
}

/** 把一条便签转成纯文本（导出 .txt 用） */
export function noteToText(note) {
  const title = (note && note.title || '').trim() || '无标题';
  const body = (note && note.body || '').replace(/\s+$/, '');
  return body ? `${title}\n\n${body}\n` : `${title}\n`;
}

/* ============================================================
   编辑页
   ============================================================ */

function formSnapshot() {
  return `${$('#noteTitle').value}\u0000${$('#noteBody').value}`;
}

function openEditor(note) {
  const titleEl = $('#noteTitle');
  const bodyEl = $('#noteBody');
  editing = {
    id: note ? note.id : null,
    pinned: note ? !!note.pinned : false,
    dirty: false,
    snapshot: '',
  };
  titleEl.value = note ? note.title || '' : '';
  bodyEl.value = note ? note.body || '' : '';
  editing.snapshot = formSnapshot();

  $('#editorHeading').textContent = note ? '编辑便签' : '新建便签';
  updatePinButton();
  $('#noteDelete').hidden = !note;
  $('#noteStamp').textContent = note
    ? `上次修改 ${fmtDate(note.updatedAt || note.createdAt)}`
    : '还没保存';
  updateCount();

  editor().hidden = false;
  document.body.classList.add('no-scroll');
  // 新便签直接聚焦标题；旧便签聚焦到正文末尾
  if (note) {
    bodyEl.focus({ preventScroll: true });
    const end = bodyEl.value.length;
    try { bodyEl.setSelectionRange(end, end); } catch (_) { /* 忽略 */ }
  } else {
    titleEl.focus({ preventScroll: true });
  }
}

function closeEditorUi() {
  editor().hidden = true;
  document.body.classList.remove('no-scroll');
  editing = null;
}

function markDirty() {
  if (!editing) return;
  editing.dirty = formSnapshot() !== editing.snapshot;
  $('#noteStamp').textContent = editing.dirty ? '有未保存的修改' : '已保存';
  updateCount();
}

/** 编辑页正文的有效字数（不计空白） */
function updateCount() {
  const el = $('#noteCount');
  if (!el) return;
  const chars = $('#noteBody').value.replace(/\s/g, '').length;
  el.textContent = chars ? `${chars} 字` : '';
}

/** 导出当前编辑页的内容为 .txt（未保存的修改也会一起导出） */
async function exportNote() {
  if (!editing) return;
  const title = $('#noteTitle').value.trim();
  const body = $('#noteBody').value.replace(/\s+$/, '');
  if (!title && !body.trim()) {
    toast('先写点内容再导出');
    return;
  }
  const blob = new Blob([noteToText({ title, body })], { type: 'text/plain;charset=utf-8' });
  try {
    const result = await shareOrDownload(blob, `${safeFileName(title || '便签')}.txt`, title || '便签');
    if (result === 'shared') toast('已打开分享');
    else if (result === 'downloaded') toast('已导出文本文件');
  } catch (err) {
    console.error(err);
    toast('导出失败，请重试');
  }
}

/**
 * 把当前编辑页存成便签（不关闭编辑页），让“转为待办”产生的待办能可靠地指回原便签。
 * 新便签会先落库并补上 id；旧便签有未保存修改时一并保存。
 */
async function ensureNoteSaved() {
  const title = $('#noteTitle').value.trim();
  const body = $('#noteBody').value.replace(/\s+$/, '');
  const state = editing;
  let note = state.id ? notes.find((n) => n.id === state.id) : null;
  const now = Date.now();
  if (!note) {
    note = { id: uid(), title, body, pinned: !!state.pinned, createdAt: now, updatedAt: now };
    await db.put('notes', note);
    notes.push(note);
    state.id = note.id;
    $('#noteDelete').hidden = false;
  } else if (note.title !== title || note.body !== body || !!note.pinned !== !!state.pinned) {
    note.title = title;
    note.body = body;
    note.pinned = !!state.pinned;
    note.updatedAt = now;
    await db.put('notes', note);
  }
  state.snapshot = formSnapshot();
  state.dirty = false;
  $('#noteStamp').textContent = '已保存';
  renderNotes();
  refreshTodos();
  return note;
}

/** 编辑页“转待办”：把便签正文按行写成待办，并记录来源便签 */
async function convertToTodo() {
  if (!editing) return;
  const title = $('#noteTitle').value.trim();
  const body = $('#noteBody').value;
  if (!title && !body.trim()) {
    toast('先写点内容再转成待办');
    return;
  }
  const btn = $('#noteToTodo');
  btn.disabled = true;
  try {
    const note = await ensureNoteSaved();
    const res = await addTodosFromNote(note.title, note.body, note.id);
    if (res.added) {
      toast(`已添加 ${res.added} 条待办${res.skipped ? `，跳过 ${res.skipped} 条重复` : ''}`);
    } else {
      toast('这条便签的内容已经在待办里了');
    }
  } catch (err) {
    console.error(err);
    toast('转待办失败，请重试');
  } finally {
    btn.disabled = false;
  }
}

function updatePinButton() {
  const btn = $('#notePinToggle');
  const on = !!(editing && editing.pinned);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on ? '取消置顶' : '置顶';
}

function togglePinInEditor() {
  if (!editing) return;
  editing.pinned = !editing.pinned;
  updatePinButton();
}

async function closeEditor() {
  if (!editing) return;
  if (editing.dirty) {
    const discard = await confirmDialog({
      title: '放弃这次修改？',
      message: '刚才的修改还没有保存，返回后会丢失。',
      confirmText: '放弃修改',
      cancelText: '继续编辑',
    });
    if (!discard) return;
  }
  closeEditorUi();
}

async function saveEditor() {
  if (!editing) return;
  const title = $('#noteTitle').value.trim();
  const body = $('#noteBody').value.replace(/\s+$/, '');
  const state = editing;

  // 全空的便签不保存
  if (!title && !body.trim()) {
    if (state.id) {
      // 已存在的便签被清空：询问是否删除
      const existing = notes.find((n) => n.id === state.id);
      if (existing) {
        const ok = await confirmDialog({
          title: '便签内容已清空',
          message: '标题和正文都是空的，要删除这条便签吗？',
          confirmText: '删除便签',
          cancelText: '保留并返回',
        });
        if (ok) {
          try {
            await db.del('notes', existing.id);
            notes = notes.filter((n) => n.id !== existing.id);
            refreshTodos();
            toast('已删除');
          } catch (err) {
            console.error(err);
            toast('删除失败，请重试');
            return;
          }
        }
      }
    }
    closeEditorUi();
    renderNotes();
    return;
  }

  const now = Date.now();
  let note;
  if (state.id) {
    note = notes.find((n) => n.id === state.id);
    if (!note) { closeEditorUi(); return; }
  } else {
    note = { id: uid(), title: '', body: '', pinned: false, createdAt: now, updatedAt: now };
  }
  note.title = title;
  note.body = body;
  note.pinned = state.pinned;
  note.updatedAt = now;

  const saveBtn = $('#editorSave');
  saveBtn.disabled = true;
  try {
    await db.put('notes', note);
  } catch (err) {
    console.error(err);
    toast('保存失败，请重试');
    saveBtn.disabled = false;
    return;
  }
  saveBtn.disabled = false;
  if (!state.id) notes.push(note);
  closeEditorUi();
  if (query && !matches(note)) {
    query = '';
    $('#noteSearch').value = '';
  }
  renderNotes();
  refreshTodos();
  toast('已保存');
}

async function deleteFromEditor() {
  if (!editing || !editing.id) return;
  const note = notes.find((n) => n.id === editing.id);
  if (!note) return;
  const ok = await confirmDialog({
    title: '删除这条便签？',
    message: '删除后无法恢复。',
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('notes', note.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  notes = notes.filter((n) => n.id !== note.id);
  closeEditorUi();
  renderNotes();
  refreshTodos();
  toast('已删除', { label: '撤销', onClick: restoreDeleted(note) });
}
