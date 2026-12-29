// 通用小工具：选择器、转义、时间/大小格式化、提示条、弹窗

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function uid() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let rand = '';
  for (const b of bytes) rand += b.toString(36).padStart(2, '0');
  return Date.now().toString(36) + '-' + rand.slice(0, 10);
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function svg(name, cls = 'icon') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

/** 秒 → "MM:SS"，超过一小时为 "H:MM:SS" */
export function fmtClock(total) {
  const t = Math.max(0, Math.floor(Number(total) || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 时间戳 → "今天 14:05" / "昨天 09:12" / "12月27日 14:05" / "2025年12月27日" */
export function fmtDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86400000);
  if (diffDays === 0) return `今天 ${hm}`;
  if (diffDays === 1) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function debounce(fn, ms) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/* ---------- 提示条 ---------- */

export function toast(message, action = null) {
  const host = $('#toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = message;
  el.appendChild(text);
  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      dismiss();
      action.onClick();
    });
    el.appendChild(btn);
  }
  host.appendChild(el);
  // 最多同时留 3 条
  while (host.children.length > 3) host.firstElementChild.remove();

  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  };
  const timer = setTimeout(dismiss, action ? 4600 : 2600);
}

/* ---------- 确认弹窗 ---------- */

export function confirmDialog({
  title, message, confirmText = '确定', cancelText = '取消', danger = true,
}) {
  const dlg = $('#dialog');
  $('#dialogTitle').textContent = title;
  $('#dialogMsg').textContent = message;
  const ok = $('#dialogOk');
  const cancel = $('#dialogCancel');
  ok.textContent = confirmText;
  cancel.textContent = cancelText;
  ok.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
  dlg.hidden = false;
  ok.focus();

  return new Promise((resolve) => {
    const finish = (value) => {
      dlg.hidden = true;
      dlg.onclick = null;
      ok.onclick = null;
      cancel.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') finish(false); };
    ok.onclick = () => finish(true);
    cancel.onclick = () => finish(false);
    dlg.onclick = (e) => { if (e.target === dlg) finish(false); };
    document.addEventListener('keydown', onKey);
  });
}

/* ---------- 单行输入弹窗（重命名） ---------- */

export function promptDialog({
  title = '重命名', value = '', placeholder = '名称', confirmText = '确定', maxLength = 80,
}) {
  const dlg = $('#renameDialog');
  const input = $('#renameInput');
  const ok = $('#renameOk');
  const cancel = $('#renameCancel');
  $('#renameTitle').textContent = title;
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = maxLength;
  ok.textContent = confirmText;
  dlg.hidden = false;
  input.focus();
  input.select();

  return new Promise((resolve) => {
    const finish = (v) => {
      dlg.hidden = true;
      ok.onclick = null;
      cancel.onclick = null;
      input.onkeydown = null;
      dlg.onclick = null;
      resolve(v);
    };
    const submit = () => {
      const v = input.value.trim();
      if (!v) { input.focus(); return; }
      finish(v);
    };
    ok.onclick = submit;
    cancel.onclick = () => finish(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      if (e.key === 'Escape') finish(null);
    };
    dlg.onclick = (e) => { if (e.target === dlg) finish(null); };
  });
}

/** 复制文本到剪贴板（带降级方案） */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* 走降级 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

/** 文件名里不能出现的字符统一换成下划线 */
export function safeFileName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'file';
}

/** APK（Capacitor）里取原生的 Filesystem / Share 插件；普通浏览器返回 null */
function nativeSharePlugins() {
  const cap = typeof window !== 'undefined' ? window.Capacitor : null;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;
  const plugins = cap.Plugins || {};
  if (!plugins.Filesystem || !plugins.Share) return null;
  return { filesystem: plugins.Filesystem, share: plugins.Share };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const comma = text.indexOf(',');
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsDataURL(blob);
  });
}

/** 导出文件：APK 里走原生分享面板（可存到“文件”/发给别人/存相册），浏览器里走系统分享或直接下载 */
export async function shareOrDownload(blob, fileName, title) {
  const name = safeFileName(fileName);
  const type = blob.type || 'application/octet-stream';

  const native = nativeSharePlugins();
  if (native) {
    try {
      // 先写进应用缓存目录，再把文件交给系统分享面板
      const data = await blobToBase64(blob);
      const saved = await native.filesystem.writeFile({ path: name, data, directory: 'CACHE' });
      await native.share.share({ title: title || name, files: [saved.uri] });
      return 'shared';
    } catch (err) {
      if (/cancel|取消/i.test(String((err && err.message) || err))) return 'cancelled';
      console.warn('系统分享失败，改用浏览器下载', err);
    }
  }

  const file = new File([blob], name, { type });
  if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
    }
  }
  downloadBlob(blob, name);
  return 'downloaded';
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
