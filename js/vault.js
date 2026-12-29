// 密码本：主密码解锁，条目用 AES-GCM 加密后才写入本机数据库。
// 主密码本身不保存，密钥只留在内存里；刷新页面或手动锁定后需要重新输入。

import {
  $, $$, esc, svg, uid, fmtDate, toast, confirmDialog, copyText,
} from './util.js';
import * as db from './db.js';

const ITERATIONS = 310000;
const AUTO_LOCK_MS = 3 * 60 * 1000; // 切到后台超过 3 分钟自动锁定
const MARK = 'lanpiben-vault';

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

let meta = null;       // { id:'meta', salt, iterations, check:{iv,ct}, hint }
let key = null;        // CryptoKey，仅内存
let entries = [];      // 已解密条目 [{id,name,user,pass,note,updatedAt}]
let editing = null;    // { id|null }
let revealed = new Set();
let vaultQuery = '';
let hiddenAt = 0;

/* ============================================================
   加解密
   ============================================================ */

function hasCrypto() {
  return !!(window.crypto && window.crypto.subtle && typeof crypto.subtle.deriveKey === 'function');
}

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength);
}

async function deriveKey(password, salt, iterations) {
  const baseKey = await crypto.subtle.importKey(
    'raw', textEnc.encode(password), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toBytes(salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptJson(cryptoKey, obj) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, cryptoKey, textEnc.encode(JSON.stringify(obj)),
  );
  return { iv, ct };
}

async function decryptJson(cryptoKey, payload) {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toBytes(payload.iv) }, cryptoKey, payload.ct,
  );
  return JSON.parse(textDec.decode(plain));
}

/* ============================================================
   初始化与视图切换
   ============================================================ */

export async function initVault() {
  $('#vaultSetupForm').addEventListener('submit', onSetupSubmit);
  $('#vaultUnlockForm').addEventListener('submit', onUnlockSubmit);
  $('#newEntryBtn').addEventListener('click', () => openEntryEditor(null));
  $('#lockBtn').addEventListener('click', () => {
    lock();
    toast('密码本已锁定');
  });
  $('#vaultSearch').addEventListener('input', (e) => {
    vaultQuery = e.target.value.trim().toLowerCase();
    renderEntries();
  });
  $('#vaultList').addEventListener('click', onEntryClick);

  $('#entryBack').addEventListener('click', closeEntryEditor);
  $('#entrySave').addEventListener('click', saveEntry);
  $('#entryForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveEntry();
  });
  $('#entryGen').addEventListener('click', () => {
    const input = $('#entryPass');
    input.value = generatePassword(16);
    input.focus();
  });
  $('#entryEditor').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveEntry();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
    } else if (key && hiddenAt && Date.now() - hiddenAt > AUTO_LOCK_MS) {
      lock();
      toast('已离开一段时间，密码本自动锁定');
    }
  });

  try {
    meta = await db.get('vault', 'meta');
  } catch (err) {
    console.error(err);
    meta = null;
    toast('读取密码本失败');
  }

  if (!hasCrypto()) {
    showView('setup');
    showSetupError('当前环境不支持加密（需要 https 或安装成应用后使用）。密码本暂时无法在这里工作。');
    return;
  }

  if (!meta) {
    showView('setup');
    return;
  }
  showHint();
  showView('locked');
}

function showView(name) {
  $('#vaultSetup').hidden = name !== 'setup';
  $('#vaultLocked').hidden = name !== 'locked';
  $('#vaultOpen').hidden = name !== 'open';
}

function showHint() {
  const el = $('#vaultHintLine');
  if (meta && meta.hint) {
    el.hidden = false;
    el.innerHTML = `提示：<strong>${esc(meta.hint)}</strong>`;
  } else {
    el.hidden = true;
    el.textContent = '';
  }
}

function showSetupError(text) {
  const el = $('#setupError');
  el.textContent = text || '';
  el.hidden = !text;
}

function showUnlockError(text) {
  const el = $('#unlockError');
  el.textContent = text || '';
  el.hidden = !text;
}

function entryError(text) {
  const el = $('#entryError');
  el.textContent = text || '';
  el.hidden = !text;
}

function setBusy(btn, busy, text) {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.disabled = true;
    btn.textContent = text || '请稍候…';
  } else {
    btn.disabled = false;
    if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
      delete btn.dataset.label;
    }
  }
}

/* ============================================================
   设置主密码 / 解锁 / 锁定
   ============================================================ */

async function onSetupSubmit(e) {
  e.preventDefault();
  showSetupError('');

  const p1El = $('#setupPass1');
  const p2El = $('#setupPass2');
  const p1 = p1El.value;
  const p2 = p2El.value;
  const hint = $('#setupHint').value.trim();

  if (!hasCrypto()) {
    showSetupError('当前环境不支持加密，密码本暂时无法使用。');
    return;
  }
  if (p1.length < 6) {
    showSetupError('主密码至少 6 位。');
    p1El.focus();
    return;
  }
  if (p1 !== p2) {
    showSetupError('两次输入的主密码不一致。');
    p2El.focus();
    return;
  }

  const btn = $('#vaultSetupForm button[type="submit"]');
  setBusy(btn, true, '正在创建…');
  try {
    const salt = randomBytes(16);
    const newKey = await deriveKey(p1, salt, ITERATIONS);
    const check = await encryptJson(newKey, { mark: MARK, v: 1 });
    const newMeta = {
      id: 'meta',
      salt,
      iterations: ITERATIONS,
      check,
      hint,
      createdAt: Date.now(),
    };
    await db.put('vault', newMeta);
    meta = newMeta;
    key = newKey;
    entries = [];
    revealed = new Set();
    vaultQuery = '';
    $('#vaultSearch').value = '';
    $('#vaultSetupForm').reset();
    showView('open');
    renderEntries();
    toast('密码本已创建，可以开始保存密码了');
  } catch (err) {
    console.error(err);
    showSetupError('创建失败，请重试。');
  } finally {
    setBusy(btn, false);
  }
}

async function onUnlockSubmit(e) {
  e.preventDefault();
  showUnlockError('');
  const passEl = $('#unlockPass');

  if (!hasCrypto()) {
    showUnlockError('当前环境不支持加密，密码本暂时无法解锁。');
    return;
  }
  if (!meta) {
    showView('setup');
    return;
  }
  const pass = passEl.value;
  if (!pass) {
    showUnlockError('请输入主密码。');
    passEl.focus();
    return;
  }

  const btn = $('#unlockBtn');
  setBusy(btn, true, '正在解锁…');
  try {
    const tryKey = await deriveKey(pass, meta.salt, meta.iterations || ITERATIONS);
    let check = null;
    try {
      check = await decryptJson(tryKey, meta.check);
    } catch (_) {
      check = null;
    }
    if (!check || check.mark !== MARK) {
      showUnlockError('主密码不正确，再试一次。');
      passEl.select();
      return;
    }
    key = tryKey;
    await loadEntries();
    revealed = new Set();
    passEl.value = '';
    showView('open');
    renderEntries();
    toast('已解锁');
  } catch (err) {
    console.error(err);
    showUnlockError('解锁失败，请重试。');
  } finally {
    setBusy(btn, false);
  }
}

async function loadEntries() {
  const rows = (await db.all('vault')).filter((r) => r && r.id !== 'meta');
  const out = [];
  for (const row of rows) {
    try {
      const data = await decryptJson(key, row);
      out.push({
        id: row.id,
        name: String(data.name || '未命名'),
        user: String(data.user || ''),
        pass: String(data.pass || ''),
        note: String(data.note || ''),
        updatedAt: row.updatedAt || 0,
      });
    } catch (err) {
      console.warn('有一条密码记录无法解密，已跳过', err);
    }
  }
  out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  entries = out;
}

function lock() {
  key = null;
  entries = [];
  revealed = new Set();
  editing = null;
  closeEntryEditor();
  // 把已解密的内容从页面里彻底清掉，只留加密数据在数据库里
  vaultQuery = '';
  const search = $('#vaultSearch');
  if (search) search.value = '';
  const listEl = $('#vaultList');
  if (listEl) listEl.innerHTML = '';
  const emptyEl = $('#vaultEmpty');
  if (emptyEl) emptyEl.hidden = true;
  showUnlockError('');
  $('#unlockPass').value = '';
  showHint();
  showView('locked');
}

/* ============================================================
   条目列表
   ============================================================ */

function matchesQuery(entry) {
  if (!vaultQuery) return true;
  return `${entry.name}\n${entry.user}\n${entry.note}`.toLowerCase().includes(vaultQuery);
}

function renderEntries() {
  const listEl = $('#vaultList');
  const emptyEl = $('#vaultEmpty');
  if (!key) { listEl.innerHTML = ''; return; }

  const shown = entries.filter(matchesQuery);
  const countEl = $('#newEntryBtn');
  if (countEl) countEl.setAttribute('aria-label', entries.length ? `添加密码，当前 ${entries.length} 条` : '添加密码');

  if (entries.length === 0) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    $('#vaultEmpty .empty-title').textContent = '还没有保存任何密码';
    $('#vaultEmpty .empty-text').textContent = '点右上角“添加”，记下网站或应用的账号密码。';
    return;
  }
  if (shown.length === 0) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    $('#vaultEmpty .empty-title').textContent = '没有找到匹配的条目';
    $('#vaultEmpty .empty-text').textContent = '换个关键词试试，或者清空搜索框。';
    return;
  }
  emptyEl.hidden = true;
  listEl.innerHTML = shown.map(entryHtml).join('');
}

function entryHtml(entry) {
  const shown = revealed.has(entry.id);
  const passText = shown ? esc(entry.pass) : '•'.repeat(Math.min(14, Math.max(8, entry.pass.length)));
  return `<article class="entry-item" data-id="${esc(entry.id)}">
    <div class="entry-head">
      <h3 class="entry-name">${esc(entry.name)}</h3>
      <div class="entry-actions">
        <button class="icon-btn sm" type="button" data-act="reveal" aria-pressed="${shown ? 'true' : 'false'}" title="${shown ? '隐藏密码' : '显示密码'}" aria-label="${shown ? '隐藏' : '显示'} ${esc(entry.name)} 的密码">${svg(shown ? 'eye-off' : 'eye')}</button>
        <button class="icon-btn sm" type="button" data-act="copy-pass" title="复制密码" aria-label="复制 ${esc(entry.name)} 的密码">${svg('copy')}</button>
        <button class="icon-btn sm" type="button" data-act="edit" title="编辑" aria-label="编辑 ${esc(entry.name)}">${svg('pencil')}</button>
        <button class="icon-btn sm danger" type="button" data-act="delete" title="删除" aria-label="删除 ${esc(entry.name)}">${svg('trash')}</button>
      </div>
    </div>
    <div class="entry-row">
      <span class="label">账号</span>
      <span class="entry-val">${esc(entry.user || '未填写')}</span>
      ${entry.user ? `<button class="icon-btn sm" type="button" data-act="copy-user" title="复制账号" aria-label="复制 ${esc(entry.name)} 的账号">${svg('copy')}</button>` : ''}
    </div>
    <div class="entry-row">
      <span class="label">密码</span>
      <span class="entry-val mono">${passText}</span>
    </div>
    ${entry.note ? `<p class="entry-note">${esc(entry.note)}</p>` : ''}
  </article>`;
}

async function onEntryClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn || !key) return;
  const wrap = btn.closest('.entry-item');
  if (!wrap) return;
  const entry = entries.find((x) => x.id === wrap.dataset.id);
  if (!entry) return;

  switch (btn.dataset.act) {
    case 'reveal': {
      if (revealed.has(entry.id)) revealed.delete(entry.id);
      else revealed.add(entry.id);
      renderEntries();
      break;
    }
    case 'copy-user': {
      const ok = await copyText(entry.user);
      toast(ok ? '账号已复制' : '复制失败，请手动选择复制');
      break;
    }
    case 'copy-pass': {
      const ok = await copyText(entry.pass);
      toast(ok ? '密码已复制，用完记得清空剪贴板' : '复制失败，请手动选择复制');
      break;
    }
    case 'edit':
      openEntryEditor(entry);
      break;
    case 'delete':
      deleteEntry(entry);
      break;
    default:
      break;
  }
}

async function deleteEntry(entry) {
  const ok = await confirmDialog({
    title: '删除这条密码？',
    message: `“${entry.name}”删除后无法恢复，请确认你已经不再需要它。`,
    confirmText: '删除',
  });
  if (!ok) return;
  try {
    await db.del('vault', entry.id);
  } catch (err) {
    console.error(err);
    toast('删除失败，请重试');
    return;
  }
  entries = entries.filter((x) => x.id !== entry.id);
  revealed.delete(entry.id);
  renderEntries();
  toast('已删除');
}

/* ============================================================
   条目编辑页
   ============================================================ */

function openEntryEditor(entry) {
  if (!key) return;
  editing = { id: entry ? entry.id : null };
  $('#entryHeading').textContent = entry ? '编辑密码' : '添加密码';
  $('#entryName').value = entry ? entry.name : '';
  $('#entryUser').value = entry ? entry.user : '';
  $('#entryPass').value = entry ? entry.pass : '';
  $('#entryNote').value = entry ? entry.note : '';
  // 编辑页里的密码先显示明文，方便核对
  $('#entryPass').type = 'text';
  entryError('');
  $('#entryEditor').hidden = false;
  document.body.classList.add('no-scroll');
  $('#entryName').focus({ preventScroll: true });
}

function closeEntryEditor() {
  const el = $('#entryEditor');
  if (!el || el.hidden) return;
  el.hidden = true;
  document.body.classList.remove('no-scroll');
  // 离开时清掉输入框里的明文
  ['#entryName', '#entryUser', '#entryPass', '#entryNote'].forEach((sel) => {
    const input = $(sel);
    if (input) input.value = '';
  });
  entryError('');
}

function generatePassword(length = 16) {
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_=+';
  const all = lower + upper + digits + symbols;
  const pick = (pool) => {
    const limit = 256 - (256 % pool.length);
    const buf = new Uint8Array(1);
    for (;;) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) return pool[buf[0] % pool.length];
    }
  };
  // 0 ~ max-1 的无偏随机整数（拒绝采样，避免取模偏差）
  const randInt = (max) => {
    const limit = 256 - (256 % max);
    const buf = new Uint8Array(1);
    for (;;) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) return buf[0] % max;
    }
  };
  const chars = [pick(lower), pick(upper), pick(digits), pick(symbols)];
  while (chars.length < length) chars.push(pick(all));
  // 洗牌（Fisher–Yates）
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function saveEntry() {
  if (!editing) return;
  if (!key) {
    closeEntryEditor();
    toast('密码本已锁定，请重新解锁');
    return;
  }
  entryError('');
  const state = editing;
  const name = $('#entryName').value.trim();
  const user = $('#entryUser').value.trim();
  const pass = $('#entryPass').value;
  const note = $('#entryNote').value.trim();

  if (!name) {
    entryError('请填写名称，比如“微信”或“公司邮箱”。');
    $('#entryName').focus();
    return;
  }
  if (!pass) {
    entryError('请填写要保存的密码。');
    $('#entryPass').focus();
    return;
  }

  const btn = $('#entrySave');
  btn.disabled = true;
  try {
    const id = state.id || uid();
    const now = Date.now();
    const enc = await encryptJson(key, { name, user, pass, note });
    await db.put('vault', { id, iv: enc.iv, ct: enc.ct, updatedAt: now });

    const entry = { id, name, user, pass, note, updatedAt: now };
    const idx = entries.findIndex((x) => x.id === id);
    if (idx >= 0) entries[idx] = entry;
    else entries.unshift(entry);
    entries.sort((a, b) => b.updatedAt - a.updatedAt);

    editing = null;
    closeEntryEditor();
    renderEntries();
    toast('已加密保存');
  } catch (err) {
    console.error(err);
    entryError('保存失败，请重试。');
  } finally {
    btn.disabled = false;
  }
}

/** 给外部用：当前是否已解锁 */
export function isVaultUnlocked() {
  return !!key;
}
