// 备份与恢复：把便签、待办、账目、倒数日、闹钟、涂鸦、密码本（密文）导出成一个 JSON 文件，也能从备份文件恢复。
// 录音和音频库里的 Blob 体积大，不包含在备份里。

import { $, toast, confirmDialog, shareOrDownload } from './util.js';
import * as db from './db.js';

export const BACKUP_APP = 'lanpiben';
export const BACKUP_FORMAT = 1;
export const BACKUP_STORES = ['notes', 'todos', 'ledger', 'countdowns', 'alarms', 'sketches', 'vault'];
export const BACKUP_LABELS = {
  notes: '便签',
  todos: '待办',
  ledger: '账目',
  countdowns: '倒数日',
  alarms: '闹钟',
  sketches: '涂鸦',
  vault: '密码本（密文）',
};

/* ---------- 二进制（Uint8Array / ArrayBuffer / Blob）与 JSON 的互转 ---------- */

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isBlobLike(value) {
  return !!value && typeof value === 'object'
    && typeof value.arrayBuffer === 'function'
    && typeof value.type === 'string'
    && typeof value.size === 'number'
    && typeof value.slice === 'function';
}

async function blobToBytes(blob) {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsArrayBuffer(blob);
  });
}

/** 把一条记录（可能含 Uint8Array / ArrayBuffer / Blob）转成可以 JSON 序列化的普通对象 */
export async function encodeBinary(value) {
  if (value == null) return value;
  if (isBlobLike(value)) {
    return { __blob: bytesToBase64(await blobToBytes(value)), type: value.type || 'application/octet-stream' };
  }
  if (value instanceof Uint8Array) {
    return { __b64: bytesToBase64(value) };
  }
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) {
    return { __b64: bytesToBase64(new Uint8Array(value)) };
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(await encodeBinary(item));
    return out;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = await encodeBinary(value[key]);
    return out;
  }
  return value;
}

/** encodeBinary 的逆操作：把 __b64 / __blob 还原成 Uint8Array / Blob */
export function decodeBinary(value) {
  if (Array.isArray(value)) return value.map(decodeBinary);
  if (value && typeof value === 'object') {
    if (typeof value.__b64 === 'string') return base64ToBytes(value.__b64);
    if (typeof value.__blob === 'string') {
      return new Blob([base64ToBytes(value.__blob)], { type: value.type || 'application/octet-stream' });
    }
    const out = {};
    for (const key of Object.keys(value)) out[key] = decodeBinary(value[key]);
    return out;
  }
  return value;
}

/* ---------- 纯函数：生成 / 校验 ---------- */

export function buildBackup(data, now = Date.now()) {
  const stores = {};
  for (const name of BACKUP_STORES) {
    stores[name] = Array.isArray(data && data[name]) ? data[name] : [];
  }
  return {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    exportedAt: new Date(now).toISOString(),
    stores,
  };
}

export function parseBackup(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (_) {
    throw new Error('备份文件不是有效的 JSON，可能已损坏');
  }
  return obj;
}

export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('备份文件内容无法识别');
  }
  if (obj.app !== BACKUP_APP) {
    throw new Error('这不是蓝皮本的备份文件');
  }
  if (obj.format !== BACKUP_FORMAT) {
    throw new Error(`不支持的备份格式版本：${obj.format}`);
  }
  if (!obj.stores || typeof obj.stores !== 'object' || Array.isArray(obj.stores)) {
    throw new Error('备份文件缺少数据部分');
  }
  const out = {};
  for (const name of BACKUP_STORES) {
    const rows = obj.stores[name] == null ? [] : obj.stores[name];
    if (!Array.isArray(rows)) {
      throw new Error(`备份里的“${BACKUP_LABELS[name]}”不是列表`);
    }
    out[name] = rows.filter((row) => row && typeof row === 'object' && typeof row.id === 'string' && row.id);
  }
  return out;
}

function stampText(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

/* ---------- 界面动作 ---------- */

export async function exportBackup() {
  const data = {};
  for (const name of BACKUP_STORES) {
    data[name] = await encodeBinary(await db.all(name));
  }
  const backup = buildBackup(data);
  const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
  const result = await shareOrDownload(blob, `蓝皮本备份-${stampText()}.json`, '蓝皮本备份');
  if (result === 'shared') toast('已打开分享');
  else if (result === 'downloaded') toast(`已导出备份：${BACKUP_STORES.reduce((sum, name) => sum + backup.stores[name].length, 0)} 条记录`);
  else toast('已取消备份');
  return backup;
}

export async function restoreBackup(text) {
  const stores = validateBackup(parseBackup(text));
  const summary = BACKUP_STORES.map((name) => `${BACKUP_LABELS[name]} ${stores[name].length} 条`).join('、');
  const ok = await confirmDialog({
    title: '恢复这个备份？',
    message: `备份包含：${summary}。恢复会覆盖本机现有的便签、待办、账目、倒数日、闹钟、涂鸦和密码本（录音和音频库不受影响）；密码本恢复后仍要用原来的主密码解锁。`,
    confirmText: '恢复备份',
  });
  if (!ok) return false;
  for (const name of BACKUP_STORES) {
    await db.clear(name);
    for (const row of stores[name]) {
      await db.put(name, decodeBinary(row));
    }
  }
  return true;
}

export function initBackup() {
  const exportBtn = $('#backupExportBtn');
  const importBtn = $('#backupImportBtn');
  const fileInput = $('#backupFile');
  if (!exportBtn || !importBtn || !fileInput) return;

  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true;
    try {
      await exportBackup();
    } catch (err) {
      console.error(err);
      toast('备份失败，请重试');
    } finally {
      exportBtn.disabled = false;
    }
  });

  importBtn.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const done = await restoreBackup(text);
      if (done) {
        toast('恢复完成，正在刷新…');
        setTimeout(() => location.reload(), 700);
      }
    } catch (err) {
      console.error(err);
      toast((err && err.message) || '备份文件无法读取');
    }
  });
}
