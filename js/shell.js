// “命令”分区：同时支持 Stellar（Shizuku 分支）、Shizuku 和 Root（su）三种执行方式，还能运行 .sh 脚本。
// 纯浏览器 / 普通 WebView 没有原生桥接，只能显示说明，不会伪造执行结果；
// 安卓 APK 里通过原生插件 ShizukuBridge 调用：
//   - Stellar：roro.stellar.manager（服务可能是 root 或 shell 身份，看 Stellar 怎么启动的）
//   - Shizuku：moe.shizuku.privileged.api（shell 身份，uid 2000，不是 root）
//   - Root：直接调用设备上的 su（首次会弹出 su 授权框）
// 脚本交给 sh 从标准输入执行（sh -s / su -c "sh -s"），shebang 会被当成注释忽略。

import { $, toast } from './util.js';

export const SHELL_PRESETS = [
  { label: '设备型号', command: 'getprop ro.product.model' },
  { label: '安卓版本', command: 'getprop ro.build.version.release' },
  { label: '内存概况', command: 'head -n 5 /proc/meminfo' },
  { label: '第三方应用', command: 'pm list packages -3' },
  { label: '当前身份', command: 'id' },
];

export const SHELL_COMMAND_MAX = 500;
export const SHELL_SCRIPT_MAX = 64 * 1024;

/** 执行方式：auto = Stellar 已授权 → Shizuku 已授权 → 检测到 su */
export const SHELL_MODES = [
  { id: 'auto', label: '自动' },
  { id: 'root', label: 'Root' },
  { id: 'stellar', label: 'Stellar' },
  { id: 'shizuku', label: 'Shizuku' },
];

const PROVIDER_NAME = { stellar: 'Stellar', shizuku: 'Shizuku' };

function emptyProvider() {
  return { installed: false, alive: false, granted: false, uid: -1 };
}

function uidNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : -1;
}

function identityText(uid) {
  if (uid === 0) return 'uid 0（root）';
  if (uid === 2000) return 'uid 2000（shell）';
  if (uid > 0) return `uid ${uid}`;
  return '';
}

function normalizeProvider(raw, key) {
  const p = raw && typeof raw[key] === 'object' && raw[key] ? raw[key] : null;
  return {
    installed: !!(p && p.installed),
    alive: !!(p && p.alive),
    granted: !!(p && p.alive && p.granted),
    uid: p ? uidNumber(p.uid) : -1,
  };
}

/** 选当前“活动”的服务：已授权优先（Stellar 先），其次正在运行的（Stellar 先），最后是已安装未运行的 */
function pickActive(stellar, shizuku) {
  if (stellar.alive && stellar.granted) return 'stellar';
  if (shizuku.alive && shizuku.granted) return 'shizuku';
  if (stellar.alive) return 'stellar';
  if (shizuku.alive) return 'shizuku';
  if (stellar.installed) return 'stellar';
  if (shizuku.installed) return 'shizuku';
  return '';
}

/** 当前选中的执行方式能不能执行（web 环境永远不行；Root 模式只要有桥接就允许尝试 su） */
export function canRunWith(view, mode) {
  if (!view || !view.hasBridge) return false;
  const m = mode || 'auto';
  const stellar = view.stellar || emptyProvider();
  const shizuku = view.shizuku || emptyProvider();
  const root = view.root || { suFound: false, verified: false };
  if (m === 'root') return true;
  if (m === 'stellar') return !!(stellar.alive && stellar.granted);
  if (m === 'shizuku') return !!(shizuku.alive && shizuku.granted);
  return !!(stellar.alive && stellar.granted) || !!(shizuku.alive && shizuku.granted) || !!(root.suFound || root.verified);
}

/** 把“没有桥接”或插件返回的状态整理成界面用的统一结构 */
export function normalizeStatus(raw, hasBridge) {
  const base = (fields) => ({
    hasBridge: !!hasBridge,
    state: 'unknown',
    label: '',
    status: '',
    canAuth: false,
    canRun: false,
    provider: '',
    authProvider: '',
    uid: -1,
    isRoot: false,
    stellar: emptyProvider(),
    shizuku: emptyProvider(),
    root: { suFound: false, verified: false },
    ...fields,
  });

  if (!hasBridge) {
    return base({
      state: 'web',
      label: '网页不可用',
      status: '当前是网页环境，没有原生桥接，无法连接 Stellar / Shizuku，也不能调用 su。请在手机上安装蓝皮本的安卓 APK，再用它打开这个分区。',
    });
  }

  const r = raw && typeof raw === 'object' ? raw : {};
  // 兼容旧版插件（只有 installed / binderAlive / granted，没有 stellar / shizuku 字段）：按 Shizuku 处理
  const legacy = !('stellar' in r) && !('shizuku' in r);
  const stellar = legacy ? emptyProvider() : normalizeProvider(r, 'stellar');
  const shizuku = legacy
    ? normalizeProvider({ shizuku: { installed: r.installed, alive: r.binderAlive, granted: r.granted, uid: r.uid } }, 'shizuku')
    : normalizeProvider(r, 'shizuku');
  const root = { suFound: !!r.suFound, verified: !!r.rootVerified };
  const rootReady = root.suFound || root.verified;

  const active = pickActive(stellar, shizuku)
    || ((r.provider === 'stellar' || r.provider === 'shizuku') ? r.provider : '');
  const chosen = active === 'stellar' ? stellar : active === 'shizuku' ? shizuku : null;
  const suHint = rootReady ? '检测到了 su，也可以把执行方式切到 Root。' : '设备已 root 的话，也可以把执行方式切到 Root 试试。';

  // 1) 有服务正在运行且已授权
  if (chosen && chosen.alive && chosen.granted) {
    const name = PROVIDER_NAME[active];
    const uid = chosen.uid >= 0 ? chosen.uid : uidNumber(r.uid);
    const identity = identityText(uid);
    const which = identity ? `（${identity}）` : '';
    const extra = rootReady && uid !== 0 && !root.verified ? '如果想以 root 身份执行，可以把执行方式切到 Root。' : '';
    return base({
      state: 'granted',
      label: '已授权',
      status: `${name} 已连接并授权${which}，可以执行命令或运行 .sh 脚本。${extra}`,
      provider: active,
      uid,
      isRoot: uid === 0,
      stellar,
      shizuku,
      root,
      canRun: canRunWith({ hasBridge: true, stellar, shizuku, root }, 'auto'),
    });
  }

  // 2) 有服务正在运行但还没授权
  if (chosen && chosen.alive && !chosen.granted) {
    const name = PROVIDER_NAME[active];
    return base({
      state: 'denied',
      label: '未授权',
      status: `${name} 正在运行，但还没有授权给蓝皮本。点“申请 ${name} 授权”，在 ${name} 的弹窗里选择允许。${suHint}`,
      provider: active,
      authProvider: active,
      canAuth: true,
      stellar,
      shizuku,
      root,
      canRun: canRunWith({ hasBridge: true, stellar, shizuku, root }, 'auto'),
    });
  }

  // 3) 没有可用的 Stellar / Shizuku，但有 su
  if (rootReady) {
    return base({
      state: 'root_only',
      label: '仅有 Root',
      status: `没有检测到正在运行的 Stellar 或 Shizuku，但${root.verified ? '已经用 su 拿到过 root' : '检测到了 su'}。把执行方式选为 Root 就能执行命令或运行 .sh 脚本（首次会弹出 su 授权框）；要用 Stellar / Shizuku 的话，请先启动服务再点“重新检测”。`,
      stellar,
      shizuku,
      root,
      canRun: canRunWith({ hasBridge: true, stellar, shizuku, root }, 'auto'),
    });
  }

  // 4) 装了但服务没运行
  const installedNames = [];
  if (stellar.installed) installedNames.push('Stellar');
  if (shizuku.installed) installedNames.push('Shizuku');
  if (installedNames.length) {
    const names = installedNames.join(' 或 ');
    return base({
      state: 'not_running',
      label: '服务未运行',
      status: `安装了 ${names}，但服务没有启动。请在 ${names} 里按提示通过无线调试、电脑 ADB 或 root 启动服务，再回来点“重新检测”。${suHint}`,
      provider: active,
      stellar,
      shizuku,
      root,
    });
  }

  // 5) 什么都没装
  return base({
    state: 'not_installed',
    label: '未安装 Stellar / Shizuku',
    status: '没有检测到 Stellar（roro.stellar.manager）、Shizuku（moe.shizuku.privileged.api）或 su。请安装并启动 Stellar / Shizuku 后点“重新检测”；如果手机已经 root，可以把执行方式切到 Root 直接尝试 su。',
    stellar,
    shizuku,
    root,
  });
}

/** 有原生桥接、但 status() 还没返回时的占位状态（避免 APK 里首次打开闪一下“网页不可用”） */
function checkingStatus() {
  return {
    hasBridge: true,
    state: 'checking',
    label: '检测中…',
    status: '正在检查运行环境…',
    canAuth: false,
    canRun: false,
    provider: '',
    authProvider: '',
    uid: -1,
    isRoot: false,
    stellar: emptyProvider(),
    shizuku: emptyProvider(),
    root: { suFound: false, verified: false },
  };
}

/** 找原生桥接：Capacitor 自定义插件 ShizukuBridge，或调试时挂在 window.LanpibenShizuku 上的同接口对象 */
export function getBridge(win = typeof window !== 'undefined' ? window : null) {
  const cap = win && win.Capacitor;
  const plugin = cap && cap.Plugins && cap.Plugins.ShizukuBridge;
  if (plugin && typeof plugin.status === 'function') return plugin;
  const alt = win && win.LanpibenShizuku;
  return alt && typeof alt.status === 'function' ? alt : null;
}

export function validateCommand(text) {
  const command = String(text == null ? '' : text).trim();
  if (!command) return { ok: false, error: '先输入要执行的命令' };
  if (command.length > SHELL_COMMAND_MAX) {
    return { ok: false, error: `命令太长（最多 ${SHELL_COMMAND_MAX} 个字符）` };
  }
  return { ok: true, command };
}

function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/** 校验 .sh 脚本：去掉 BOM、把 CRLF 换成 LF，限制 64 KB（按 UTF-8 字节算） */
export function validateScript(text) {
  let script = String(text == null ? '' : text);
  if (script.charCodeAt(0) === 0xfeff) script = script.slice(1);
  script = script.replace(/\r\n?/g, '\n');
  if (!script.trim()) return { ok: false, error: '脚本是空的' };
  const bytes = utf8Length(script);
  if (bytes > SHELL_SCRIPT_MAX) {
    return { ok: false, error: `脚本太大（最多 64 KB，当前约 ${Math.ceil(bytes / 1024)} KB）` };
  }
  return { ok: true, script };
}

/** 读取用户选择的文件为文本（File.text()，不支持时退回 FileReader） */
export function readFileText(file) {
  if (!file) return Promise.reject(new Error('没有选择文件'));
  if (typeof file.text === 'function') return file.text().then((t) => String(t == null ? '' : t));
  return new Promise((resolve, reject) => {
    try {
      const Reader = typeof FileReader !== 'undefined'
        ? FileReader
        : (typeof window !== 'undefined' && window && window.FileReader ? window.FileReader : null);
      if (!Reader) {
        reject(new Error('当前环境不支持读取文件'));
        return;
      }
      const reader = new Reader();
      reader.onload = () => resolve(String(reader.result == null ? '' : reader.result));
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.readAsText(file);
    } catch (err) {
      reject(err);
    }
  });
}

/** 把插件返回的 { code, stdout, stderr, timedOut } 整理成要显示的文字 */
export function formatResult(res) {
  const r = res || {};
  const out = String(r.stdout || '').replace(/\s+$/, '');
  const err = String(r.stderr || '').replace(/\s+$/, '');
  const parts = [];
  if (out) parts.push(out);
  if (err) parts.push(`[stderr]\n${err}`);
  if (r.code != null && r.code !== 0) parts.push(`[退出码 ${r.code}]`);
  if (r.timedOut) parts.push('[执行超时，已结束]');
  if (!parts.length) parts.push(r.code === 0 || r.code == null ? '（命令没有输出）' : '[无输出]');
  return {
    text: parts.join('\n'),
    isError: !!r.timedOut || !!err || (r.code != null && r.code !== 0),
  };
}

/** 执行方式与身份说明，例如 “Stellar · uid 0（root）”“Shizuku · uid 2000（shell）”“Root · uid 0” */
export function formatVia(res) {
  const r = res || {};
  const via = r.via === 'stellar' ? 'Stellar' : r.via === 'shizuku' ? 'Shizuku' : r.via === 'root' ? 'Root' : '';
  if (!via) return '';
  const uid = uidNumber(r.uid);
  if (via === 'Root') return uid >= 0 ? `Root · uid ${uid}` : 'Root';
  if (uid >= 0) {
    const identity = identityText(uid);
    return identity ? `${via} · ${identity}` : `${via} · uid ${uid}`;
  }
  return via;
}

export function initShell() {
  const badge = $('#shellBadge');
  const statusEl = $('#shellStatus');
  const authBtn = $('#shellAuth');
  const authLabel = $('#shellAuthLabel');
  const refreshBtn = $('#shellRefresh');
  const form = $('#shellForm');
  const input = $('#shellInput');
  const runBtn = $('#shellRun');
  const outputEl = $('#shellOutput');
  const presetsEl = $('#shellPresets');
  const modesEl = $('#shellModes');
  const scriptPick = $('#shellScriptPick');
  const scriptFile = $('#shellScriptFile');
  const scriptHint = $('#shellScriptHint');
  if (!badge || !statusEl || !authBtn || !refreshBtn || !form || !input || !runBtn || !outputEl
    || !presetsEl || !modesEl || !scriptPick || !scriptFile || !scriptHint) return;

  const SCRIPT_HINT_DEFAULT = '脚本交给 sh 从标准输入执行，shebang（#! 行）会被忽略；最长 64 KB。';
  let view = getBridge() ? checkingStatus() : normalizeStatus(null, false);
  let busy = false;
  let mode = 'auto';

  presetsEl.innerHTML = SHELL_PRESETS.map((p) => `<button class="chip" type="button" data-cmd="${p.command}">${p.label}</button>`).join('');

  function selectedMode() {
    return SHELL_MODES.some((m) => m.id === mode) ? mode : 'auto';
  }

  function showOutput(text, isError) {
    outputEl.hidden = false;
    outputEl.textContent = text;
    outputEl.classList.toggle('is-error', !!isError);
  }

  function setScriptHint(text, isError) {
    scriptHint.textContent = text;
    scriptHint.classList.toggle('is-error', !!isError);
  }

  function apply(next) {
    view = next;
    badge.dataset.state = next.state;
    badge.textContent = next.label;
    statusEl.textContent = next.status;
    statusEl.classList.toggle('is-error', next.state === 'error');

    const m = selectedMode();
    const runnable = canRunWith(next, m);
    const authProvider = next.authProvider === 'stellar' || next.authProvider === 'shizuku' ? next.authProvider : '';
    const overlay = authProvider || next.provider;
    const authName = overlay === 'stellar' ? 'Stellar' : overlay === 'shizuku' ? 'Shizuku' : '';
    authLabel.textContent = authName ? `申请 ${authName} 授权` : '申请授权';
    authBtn.hidden = !next.canAuth;
    authBtn.disabled = busy;
    input.disabled = busy || !runnable;
    runBtn.disabled = busy || !runnable;
    refreshBtn.disabled = busy;
    scriptPick.disabled = busy || !runnable;
    for (const btn of modesEl.querySelectorAll('[data-mode]')) {
      const id = btn.dataset.mode;
      btn.setAttribute('aria-pressed', id === m ? 'true' : 'false');
      btn.disabled = busy;
    }
  }

  function setBusy(on) {
    busy = on;
    apply(view);
  }

  function currentBridgeCall(name) {
    const bridge = getBridge();
    if (!bridge || typeof bridge[name] !== 'function') return null;
    return bridge;
  }

  /** 重新检测桥接和授权状态；返回整理后的状态 */
  async function check() {
    const bridge = getBridge();
    if (!bridge) {
      apply(normalizeStatus(null, false));
      return view;
    }
    try {
      const raw = await bridge.status();
      apply(normalizeStatus(raw, true));
    } catch (err) {
      console.error(err);
      apply({
        hasBridge: true,
        state: 'error',
        label: '检测失败',
        status: `检测运行环境失败：${(err && err.message) || err}`,
        canAuth: false,
        canRun: false,
        provider: '',
        authProvider: '',
        uid: -1,
        isRoot: false,
        stellar: emptyProvider(),
        shizuku: emptyProvider(),
        root: { suFound: false, verified: false },
      });
    }
    return view;
  }

  async function requestAuth() {
    const bridge = currentBridgeCall('requestPermission');
    if (!bridge || !view.canAuth || busy) {
      if (!bridge && view.canAuth) toast('当前版本的原生插件不支持申请授权');
      return;
    }
    setBusy(true);
    let grantedProvider = '';
    try {
      const res = await bridge.requestPermission();
      if (res && res.granted) grantedProvider = res.provider === 'stellar' || res.provider === 'shizuku' ? res.provider : (view.authProvider || view.provider);
    } catch (err) {
      console.error(err);
      toast('申请授权失败，请重试');
    }
    await check();
    busy = false;
    apply(view);
    if (grantedProvider) {
      const s = view.stellar || emptyProvider();
      const z = view.shizuku || emptyProvider();
      const ok = grantedProvider === 'stellar' ? (s.alive && s.granted) : (z.alive && z.granted);
      if (ok) toast(`已获得 ${PROVIDER_NAME[grantedProvider]} 授权`);
    }
  }

  function rememberRootResult(res) {
    const r = res || {};
    if (r.via !== 'root') return;
    const uid = uidNumber(r.uid);
    const prev = view.root || { suFound: false, verified: false };
    let verified = prev.verified;
    if (uid === 0) verified = true;
    else if (!r.timedOut) verified = false;
    if (verified === prev.verified) return;
    const root = { suFound: prev.suFound, verified };
    const next = { ...view, root };
    next.canRun = canRunWith(next, 'auto');
    if (verified && ['not_installed', 'not_running', 'root_only'].includes(next.state)) {
      next.state = 'root_only';
      next.label = '仅有 Root';
      next.status = '已经用 su 拿到过 root（uid 0）。把执行方式选为 Root 就能执行命令或运行 .sh 脚本；要用 Stellar / Shizuku 的话，请先启动服务再点“重新检测”。';
    }
    view = next;
  }

  async function execute() {
    const bridge = getBridge();
    const m = selectedMode();
    // 没有桥接 / 当前方式不可用时什么也不做（网页里不伪造结果）
    if (!bridge || busy || !canRunWith(view, m)) return;
    const v = validateCommand(input.value);
    if (!v.ok) {
      showOutput(v.error, true);
      toast(v.error);
      return;
    }
    if (typeof bridge.run !== 'function') {
      showOutput('当前版本的原生插件不支持执行命令', true);
      return;
    }
    setBusy(true);
    showOutput(`$ ${v.command}\n执行中…`, false);
    try {
      const payload = { command: v.command };
      if (m !== 'auto') payload.mode = m;
      const res = await bridge.run(payload);
      const out = formatResult(res);
      const via = formatVia(res);
      showOutput(`$ ${v.command}\n${via ? `〔${via}〕\n` : ''}${out.text}`, out.isError);
      busy = false;
      rememberRootResult(res);
    } catch (err) {
      console.error(err);
      showOutput(`$ ${v.command}\n执行失败：${(err && err.message) || err}`, true);
      busy = false;
    }
    apply(view);
  }

  async function runPickedScript(file) {
    const bridge = getBridge();
    const m = selectedMode();
    if (!file || busy) return;
    if (!canRunWith(view, m)) return;
    if (typeof bridge.run !== 'function') {
      showOutput('当前版本的原生插件不支持执行脚本', true);
      return;
    }
    const name = String(file.name || 'script.sh');
    let text;
    try {
      text = await readFileText(file);
    } catch (err) {
      console.error(err);
      const msg = `读取脚本失败：${(err && err.message) || err}`;
      setScriptHint(msg, true);
      showOutput(msg, true);
      toast('读取脚本失败');
      return;
    }
    const v = validateScript(text);
    if (!v.ok) {
      setScriptHint(v.error, true);
      showOutput(v.error, true);
      toast(v.error);
      return;
    }
    setBusy(true);
    setScriptHint(`正在运行脚本 ${name}…`, false);
    showOutput(`$ sh ${name}\n执行中…`, false);
    try {
      const payload = { script: v.script, name };
      if (m !== 'auto') payload.mode = m;
      const res = await bridge.run(payload);
      const out = formatResult(res);
      const via = formatVia(res);
      showOutput(`$ sh ${name}\n${via ? `〔${via}〕\n` : ''}${out.text}`, out.isError);
      busy = false;
      setScriptHint(SCRIPT_HINT_DEFAULT, false);
      rememberRootResult(res);
    } catch (err) {
      console.error(err);
      busy = false;
      setScriptHint(SCRIPT_HINT_DEFAULT, false);
      showOutput(`$ sh ${name}\n执行失败：${(err && err.message) || err}`, true);
    }
    apply(view);
  }

  presetsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cmd]');
    if (!btn || busy) return;
    input.value = btn.dataset.cmd;
    if (canRunWith(view, selectedMode()) && !busy) execute();
    else input.focus();
  });
  modesEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn || busy) return;
    if (SHELL_MODES.some((mm) => mm.id === btn.dataset.mode)) mode = btn.dataset.mode;
    apply(view);
  });
  authBtn.addEventListener('click', requestAuth);
  refreshBtn.addEventListener('click', () => { check(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    execute();
  });
  scriptPick.addEventListener('click', () => {
    if (busy || scriptPick.disabled) return;
    scriptFile.value = '';
    scriptFile.click();
  });
  scriptFile.addEventListener('change', () => {
    const file = scriptFile.files && scriptFile.files[0];
    if (!file) return;
    // 先取出 File 对象再清空选择框，这样用户下次还能重新选同一个文件
    scriptFile.value = '';
    runPickedScript(file);
  });

  apply(view);
  check();
}
