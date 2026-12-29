// “KSU 模块”分区：通过 Root（su）读取 /data/adb/modules，管理 KernelSU / APatch 模块。
// 支持：列出模块与状态、启用/禁用、标记删除/取消删除、运行 action.sh、打开模块 WebUI（原生 KsuWebUiActivity）。
// 所有模块数据都来自原生桥接真正执行 root 脚本后的输出；纯浏览器里不显示假数据，也不能操作。

import { $, esc, toast, confirmDialog } from './util.js';
import { getBridge } from './shell.js';

// 提权面板：按包名自检的提权 / Root 应用。带 builtin 的安装包原样内置在蓝皮本 APK 的 assets 里，
// 由原生插件复制到 cacheDir/apps 后交给系统安装器；检测和安装都不需要 root，也不会弹 su 授权框。
export const GHOSTLOCK_PACKAGE = 'dev.pd2118.ghostlock';
export const GHOSTLOCK_VERSION = '0.6.1-pd2118';
export const ESC_APPS = [
  {
    id: 'ghostlock',
    name: 'Ghostlock',
    packageName: GHOSTLOCK_PACKAGE,
    builtin: 'ghostlock.apk',
    version: GHOSTLOCK_VERSION,
    note: '仅 iQOO Neo5 活力版（PD2118），其他机型请勿使用',
    openTip: '已打开 Ghostlock，在里面完成越狱后按返回键回到蓝皮本。',
  },
  {
    id: 'iqoo',
    name: 'iQOO 提权工具',
    packageName: 'com.iqoo.escalate',
    builtin: 'iqoo-tool.apk',
    version: '1.1',
    note: '仅 iQOO Neo6 SE，其他机型请勿使用',
    openTip: '已打开 iQOO 提权工具，按应用里的提示提权后按返回键回到蓝皮本。',
  },
  {
    id: 'kernelsu',
    name: 'KernelSU',
    packageName: 'me.weishu.kernelsu',
    builtin: 'kernelsu.apk',
    version: 'v3.3.1',
    note: '通用 Root 管理器，需要设备内核支持',
    openTip: '已打开 KernelSU，按返回键回到蓝皮本。',
  },
  {
    id: 'shizuku',
    name: 'Shizuku',
    packageName: 'moe.shizuku.privileged.api',
    note: '仅检测，请自行安装',
    openTip: '已打开 Shizuku，按返回键回到蓝皮本。',
  },
  {
    id: 'stellar',
    name: 'Stellar',
    packageName: 'roro.stellar.manager',
    note: '仅检测，请自行安装',
    openTip: '已打开 Stellar，按返回键回到蓝皮本。',
  },
];
export const ESC_WEB_TEXT = '当前是网页环境，没有原生桥接，不能检测、安装或打开这些应用。请在手机上安装蓝皮本的安卓 APK 后使用。';
export const ESC_UNSUPPORTED_TEXT = '当前原生插件不支持按包名自检提权工具，请更新蓝皮本 APK 后再试。';
export const ESC_INSTALL_TEXT = '已调起系统安装器：请在弹出的安装界面点“安装”确认（首次可能要先允许蓝皮本“安装未知应用”）。装好后回到这里点“自检”刷新状态。';
export const ESC_NEED_PERMISSION_TEXT = '请先在打开的设置页里允许“蓝皮本”安装未知应用，返回后再点一次“安装”。';

export const KSU_ROOT_DIR = '/data/adb/modules';
// 模块目录名直接拼进 root 脚本，必须先过这一关（只允许字母数字开头，后面可带 . _ -）
export const MODULE_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

const KSU_BEGIN = '__LBP_KSU_BEGIN__';
const KSU_END = '__LBP_KSU_END__';
const KSU_NODIR = '__LBP_KSU_NODIR__';
const KSU_OK = '__LBP_KSU_OK__';
const KSU_ERR = '__LBP_KSU_ERR__';
const KSU_RC = '__LBP_KSU_RC__';

export const MODULE_ACTIONS = ['disable', 'enable', 'remove', 'unremove', 'action'];
const DONE_TEXT = {
  disable: '已禁用',
  enable: '已启用',
  remove: '已标记删除',
  unremove: '已取消删除',
};

export function isValidModuleId(id) {
  return typeof id === 'string' && MODULE_ID_RE.test(id);
}

/** 把字符串安全地放进 sh 的单引号里（内部的单引号变成 '\''） */
export function shQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, "'\\''")}'`;
}

/** 解码脚本里 base64 输出的 UTF-8 文本（坏数据返回空字符串） */
export function decodeBase64Utf8(input) {
  const s = String(input == null ? '' : input);
  if (!s) return '';
  try {
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    let enc = '';
    for (let i = 0; i < bytes.length; i++) enc += `%${bytes[i].toString(16).padStart(2, '0')}`;
    return decodeURIComponent(enc);
  } catch (_) {
    return '';
  }
}

function clipText(value, max) {
  const s = String(value == null ? '' : value).trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 标志位字母 → 能力对象：D=禁用 R=待删除 U=待更新 M=跳过挂载 A=action W=WebUI S=service P=post-fs-data X=uninstall */
export function parseModuleFlags(flags) {
  const f = String(flags == null ? '' : flags);
  return {
    disabled: f.includes('D'),
    remove: f.includes('R'),
    update: f.includes('U'),
    skipMount: f.includes('M'),
    hasAction: f.includes('A'),
    hasWebUi: f.includes('W'),
    hasService: f.includes('S'),
    hasPostFsData: f.includes('P'),
    hasUninstall: f.includes('X'),
  };
}

/** 模块当前显示状态：待删除 > 已禁用 > 已启用 */
export function moduleStatus(m) {
  if (m && m.remove) return { key: 'remove', label: '待删除' };
  if (m && m.disabled) return { key: 'disabled', label: '已禁用' };
  return { key: 'active', label: '已启用' };
}

/** 现在能不能运行 action.sh / 打开 WebUI：模块要处于启用状态，且没有等待重启生效的标志 */
export function canRunModuleTools(m) {
  return !!(m && !m.disabled && !m.remove && !m.update);
}

export function moduleSummary(modules) {
  const list = Array.isArray(modules) ? modules : [];
  const s = { total: list.length, enabled: 0, disabled: 0, remove: 0, update: 0 };
  for (const m of list) {
    if (m.remove) s.remove++;
    else if (m.disabled) s.disabled++;
    else s.enabled++;
    if (m.update) s.update++;
  }
  return s;
}

/**
 * 解析 list 脚本的 stdout。
 * 返回 { ok, noDir, modules, error }；每行格式：id|name|version|versionCode|author|description|updateJson|flags，
 * 前 7 列是 base64（UTF-8），flags 是固定字母串，所以模块内容里即使有 | 或换行也不会串列。
 */
export function parseModuleList(stdout) {
  const text = String(stdout == null ? '' : stdout).replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines.some((line) => line.trim() === KSU_NODIR)) {
    return { ok: true, noDir: true, modules: [], error: '' };
  }
  const begin = lines.findIndex((line) => line.trim() === KSU_BEGIN);
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === KSU_END) { end = i; break; }
  }
  if (begin === -1 || end === -1 || end <= begin) {
    return { ok: false, noDir: false, modules: [], error: '没有读到完整的模块列表（root 脚本可能没有执行完）' };
  }

  const modules = [];
  const seen = new Set();
  for (let i = begin + 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const parts = line.split('|');
    if (parts.length !== 8) continue;
    const id = decodeBase64Utf8(parts[0]);
    if (!isValidModuleId(id) || seen.has(id)) continue;
    const name = clipText(decodeBase64Utf8(parts[1]), 200) || id;
    const version = clipText(decodeBase64Utf8(parts[2]), 120);
    const versionCode = clipText(decodeBase64Utf8(parts[3]), 40);
    const author = clipText(decodeBase64Utf8(parts[4]), 160);
    const description = clipText(decodeBase64Utf8(parts[5]), 1200);
    const updateJson = decodeBase64Utf8(parts[6]);
    const flags = parseModuleFlags(parts[7]);
    seen.add(id);
    modules.push({
      id, name, version, versionCode, author, description, hasUpdateJson: !!updateJson, ...flags,
    });
  }

  const order = { active: 0, disabled: 1, remove: 2 };
  modules.sort((a, b) => {
    const d = order[moduleStatus(a).key] - order[moduleStatus(b).key];
    if (d !== 0) return d;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return { ok: true, noDir: false, modules, error: '' };
}

/** 读模块列表的 root 脚本。只输出固定标记 + base64 字段，不把模块内容当代码执行。 */
export function buildListScript() {
  return [
    `KSU_ROOT=${KSU_ROOT_DIR}`,
    'if [ ! -d "$KSU_ROOT" ]; then',
    `  printf '${KSU_NODIR}\\n'`,
    '  exit 0',
    'fi',
    `printf '${KSU_BEGIN}\\n'`,
    'b64() { printf \'%s\' "$1" | base64 | tr -d \'\\n\'; }',
    'CR=$(printf \'\\r\')',
    'for d in "$KSU_ROOT"/*; do',
    '  [ -d "$d" ] || continue',
    '  [ -L "$d" ] && continue',
    '  id=${d##*/}',
    '  name=\'\'; version=\'\'; versionCode=\'\'; author=\'\'; description=\'\'; updateJson=\'\'',
    '  if [ -f "$d/module.prop" ]; then',
    '    while IFS= read -r line || [ -n "$line" ]; do',
    '      line=${line%"$CR"}',
    '      case $line in',
    '        name=*) name=${line#name=} ;;',
    '        version=*) version=${line#version=} ;;',
    '        versionCode=*) versionCode=${line#versionCode=} ;;',
    '        author=*) author=${line#author=} ;;',
    '        description=*) description=${line#description=} ;;',
    '        updateJson=*) updateJson=${line#updateJson=} ;;',
    '      esac',
    '    done < "$d/module.prop"',
    '  fi',
    '  flags=\'\'',
    '  [ -e "$d/disable" ] && flags="${flags}D"',
    '  [ -e "$d/remove" ] && flags="${flags}R"',
    '  [ -e "$d/update" ] && flags="${flags}U"',
    '  [ -e "$d/skip_mount" ] && flags="${flags}M"',
    '  [ -f "$d/action.sh" ] && flags="${flags}A"',
    '  [ -f "$d/webroot/index.html" ] && flags="${flags}W"',
    '  [ -f "$d/service.sh" ] && flags="${flags}S"',
    '  [ -f "$d/post-fs-data.sh" ] && flags="${flags}P"',
    '  [ -f "$d/uninstall.sh" ] && flags="${flags}X"',
    '  printf \'%s|%s|%s|%s|%s|%s|%s|%s\\n\' "$(b64 "$id")" "$(b64 "$name")" "$(b64 "$version")" "$(b64 "$versionCode")" "$(b64 "$author")" "$(b64 "$description")" "$(b64 "$updateJson")" "$flags"',
    'done',
    `printf '${KSU_END}\\n'`,
    '',
  ].join('\n');
}

/**
 * 生成单个模块的操作脚本。
 * action：disable / enable / remove / unremove / action。
 * 所有模块操作都只动模块目录里的标记文件；删除是写入 remove 标记，重启后由 KernelSU 清理。
 */
export function buildModuleActionScript(id, action) {
  if (!isValidModuleId(id)) throw new Error('模块 ID 不合法');
  if (!MODULE_ACTIONS.includes(action)) throw new Error('不支持的模块操作');
  const dirDecl = [
    `KSU_ROOT=${KSU_ROOT_DIR}`,
    `D="$KSU_ROOT/"${shQuote(id)}`,
    'if [ ! -d "$D" ]; then',
    `  printf '${KSU_ERR}模块目录不存在，可能已经被删除或已重启清理\\n'`,
    '  exit 4',
    'fi',
  ];
  const resultLine = `printf '${KSU_OK}\\n'`;

  if (action === 'action') {
    return [
      ...dirDecl,
      'if [ -e "$D/disable" ] || [ -e "$D/remove" ] || [ -e "$D/update" ]; then',
      `  printf '${KSU_ERR}模块已禁用或正在等待重启，请重启后再运行 action.sh\\n'`,
      '  exit 5',
      'fi',
      'if [ ! -f "$D/action.sh" ]; then',
      `  printf '${KSU_ERR}这个模块没有 action.sh\\n'`,
      '  exit 4',
      'fi',
      'cd "$D" || exit 9',
      'sh ./action.sh',
      'lbp_rc=$?',
      `printf '\\n${KSU_RC}%s\\n' "$lbp_rc"`,
      'exit "$lbp_rc"',
      '',
    ].join('\n');
  }

  const lines = [...dirDecl];
  if (action === 'disable') {
    lines.push(
      'if [ -e "$D/remove" ]; then',
      `  printf '${KSU_ERR}这个模块已标记删除，不能再切换启用状态；可以先点“取消删除”\\n'`,
      '  exit 5',
      'fi',
      'if ! touch "$D/disable"; then',
      `  printf '${KSU_ERR}无法创建 disable 标记（没有写入权限）\\n'`,
      '  exit 6',
      'fi',
    );
  } else if (action === 'enable') {
    lines.push(
      'if ! rm -f "$D/disable"; then',
      `  printf '${KSU_ERR}无法删除 disable 标记（没有写入权限）\\n'`,
      '  exit 6',
      'fi',
    );
  } else if (action === 'remove') {
    lines.push(
      'if ! touch "$D/remove"; then',
      `  printf '${KSU_ERR}无法创建 remove 标记（没有写入权限）\\n'`,
      '  exit 6',
      'fi',
    );
  } else if (action === 'unremove') {
    lines.push(
      'if ! rm -f "$D/remove"; then',
      `  printf '${KSU_ERR}无法删除 remove 标记（没有写入权限）\\n'`,
      '  exit 6',
      'fi',
    );
  }
  lines.push(resultLine, '');
  return lines.join('\n');
}

/** 整理 action / 标记操作的结果：剥掉脚本标记，得出是否成功、退出码和要显示的文字 */
export function parseActionOutput(res, action = 'action') {
  const r = res || {};
  let out = String(r.stdout == null ? '' : r.stdout).replace(/\r\n?/g, '\n');
  let err = String(r.stderr == null ? '' : r.stderr).replace(/\r\n?/g, '\n');
  const timedOut = !!r.timedOut;
  const shellCode = typeof r.code === 'number' ? r.code : -1;
  // 标记只认行首（OK 还要独占一行），这样 action.sh 自己输出里碰巧出现标记字样时不会被误当成结果
  const okMarker = new RegExp(`^${KSU_OK}$`, 'm').test(out);
  let actionCode = null;
  let scriptError = '';

  out = out.replace(new RegExp(`^${KSU_OK}$`, 'gm'), '');
  out = out.replace(new RegExp(`^${KSU_RC}(-?\\d+)$`, 'gm'), (m, n) => {
    actionCode = Number(n);
    return '';
  });
  out = out.replace(new RegExp(`^${KSU_ERR}([^\\n]*)$`, 'gm'), (m, t) => {
    if (!scriptError) scriptError = t.trim();
    return '';
  });
  out = out.replace(/^\n+/, '').replace(/\s+$/, '');
  err = err.replace(/\s+$/, '');

  if (action === 'action') {
    const code = actionCode != null ? actionCode : shellCode;
    const isError = timedOut || !!scriptError || !!err || code !== 0;
    const parts = [];
    if (out) parts.push(out);
    if (scriptError) parts.push(scriptError);
    if (err) parts.push(`[stderr]\n${err}`);
    if (timedOut) parts.push('[执行超时，已结束]');
    if (!timedOut && code !== 0) parts.push(`[退出码 ${code}]`);
    if (!parts.length) parts.push(code === 0 ? '（action.sh 没有输出）' : '[无输出]');
    return { ok: !isError, isError, code, text: parts.join('\n') };
  }

  const ok = okMarker && !timedOut && shellCode === 0 && !scriptError && !err;
  let text = scriptError || err;
  if (timedOut) text = text || '等待 Root 授权超时：请在 su 弹窗里点“允许”后重试';
  if (!ok && !text) text = `操作没有成功（退出码 ${shellCode}），模块可能已被删除或没有写入权限`;
  if (ok) text = '';
  return { ok, isError: !ok, code: shellCode, text };
}

/** 只有真正拿到 uid 0 才算成功；su 被拒绝、超时都在这里转成看得懂的提示 */
export function rootFailure(res) {
  const r = res || {};
  if (r.timedOut) return '等待 Root 授权超时：如果是第一次使用，请在 su 弹窗里点“允许”后重试';
  // 只认真正的数字 0（或字符串 "0"）；uid 缺失、null 都不能当成 root
  if (r.uid === 0 || r.uid === '0') return '';
  const detail = String(r.stderr == null ? '' : r.stderr).trim();
  return detail ? `没有拿到 Root 权限：${detail}` : '没有拿到 Root 权限：请确认手机已 root，并在 su 弹窗里点“允许”后重试';
}

export function errorMessage(err) {
  return String((err && err.message) || err || '未知错误');
}

export async function runRoot(bridge, script, timeoutMs) {
  const res = await bridge.run({ script, mode: 'root', timeoutMs });
  const failed = rootFailure(res);
  if (failed) throw new Error(failed);
  return res || {};
}

/** 把解析结果整理成界面要显示的状态 */
export function buildListView(parsed) {
  if (parsed && parsed.noDir) {
    return {
      badge: '未发现 KSU',
      badgeState: 'empty',
      status: `没有找到 ${KSU_ROOT_DIR}：这台手机可能没有安装 KernelSU / APatch，或者系统不是 KernelSU 内核。`,
      empty: '',
      modules: [],
    };
  }
  const modules = parsed && Array.isArray(parsed.modules) ? parsed.modules : [];
  const s = moduleSummary(modules);
  if (!s.total) {
    return {
      badge: '0 个模块',
      badgeState: 'empty',
      status: `已读取 ${KSU_ROOT_DIR}，目前没有安装任何模块。`,
      empty: '还没有安装任何模块。',
      modules: [],
    };
  }
  const parts = [`已启用 ${s.enabled}`, `已禁用 ${s.disabled}`];
  if (s.remove) parts.push(`待删除 ${s.remove}`);
  if (s.update) parts.push(`待更新 ${s.update}`);
  return {
    badge: `${s.total} 个模块`,
    badgeState: 'ready',
    status: `共 ${s.total} 个模块：${parts.join(' · ')}。启用、禁用和删除需要重启手机后才生效。`,
    empty: '',
    modules,
  };
}

/** 生成一个模块卡片的 HTML（所有模块内容都经过 esc，避免模块把内容写成标签） */
function renderModule(m, view) {
  const id = esc(m.id);
  const name = esc(m.name || m.id);
  const st = moduleStatus(m);
  const toolsOk = canRunModuleTools(m);
  const dis = view.busy ? ' disabled' : '';

  const tags = [];
  if (m.update) tags.push('<span class="ksu-tag" data-kind="warn">待更新</span>');
  if (m.remove) tags.push('<span class="ksu-tag" data-kind="danger">重启后删除</span>');
  else if (m.disabled) tags.push('<span class="ksu-tag" data-kind="warn">重启后生效</span>');
  if (m.hasWebUi) tags.push('<span class="ksu-tag" data-kind="blue">WebUI</span>');
  if (m.hasAction) tags.push('<span class="ksu-tag">action.sh</span>');
  if (m.hasService) tags.push('<span class="ksu-tag">service.sh</span>');
  if (m.hasPostFsData) tags.push('<span class="ksu-tag">post-fs-data.sh</span>');
  if (m.skipMount) tags.push('<span class="ksu-tag">跳过挂载</span>');

  const meta = [];
  if (m.version) meta.push(`<span>v${esc(m.version)}${m.versionCode ? ` (${esc(m.versionCode)})` : ''}</span>`);
  else if (m.versionCode) meta.push(`<span>versionCode ${esc(m.versionCode)}</span>`);
  if (m.author) meta.push(`<span>作者 ${esc(m.author)}</span>`);
  meta.push(`<code>${id}</code>`);

  const buttons = [];
  if (m.remove) {
    buttons.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="unremove" data-id="${id}"${dis}>取消删除</button>`);
  } else {
    const toggle = m.disabled ? 'enable' : 'disable';
    buttons.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="${toggle}" data-id="${id}"${dis}>${m.disabled ? '启用' : '禁用'}</button>`);
    if (m.hasAction) {
      const title = toolsOk ? '' : ' title="启用并重启后才能运行 action.sh"';
      buttons.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="action" data-id="${id}"${view.busy || !toolsOk ? ' disabled' : ''}${title}>运行 action.sh</button>`);
    }
    if (m.hasWebUi) {
      let why = '';
      if (!toolsOk) why = m.update ? '重启完成更新后才能打开 WebUI' : '启用并重启后才能打开 WebUI';
      else if (!view.canOpenWebUi) why = '当前原生插件不支持打开 WebUI，请更新 APK';
      const canOpen = toolsOk && view.canOpenWebUi;
      const title = why ? ` title="${esc(why)}"` : '';
      buttons.push(`<button class="btn btn-primary btn-sm" type="button" data-action="webui" data-id="${id}"${view.busy || !canOpen ? ' disabled' : ''}${title}>打开 WebUI</button>`);
    }
    buttons.push(`<button class="btn btn-ghost btn-sm ksu-danger" type="button" data-action="remove" data-id="${id}"${dis}>删除</button>`);
  }

  return `<article class="ksu-module" data-module="${id}" data-state="${st.key}">
  <div class="ksu-module-head">
    <h3 class="ksu-module-name">${name}</h3>
    <span class="ksu-state" data-state="${st.key}">${st.label}</span>
  </div>
  <p class="ksu-meta">${meta.join(' · ')}</p>
  ${m.description ? `<p class="ksu-module-desc">${esc(m.description)}</p>` : ''}
  ${tags.length ? `<div class="ksu-tags">${tags.join('')}</div>` : ''}
  <div class="ksu-module-actions">${buttons.join('')}</div>
</article>`;
}

/* ---------- 提权面板：按包名自检 + 安装内置提权工具 ---------- */

/** 按 id 找提权应用定义（只认 ESC_APPS 里的 id，别的返回 null） */
export function findEscApp(id) {
  return ESC_APPS.find((a) => a.id === id) || null;
}

/** 原生桥接里与提权面板有关的方法（旧版插件只有 ghostlock 三个方法，网页环境一个都没有） */
export function escCapabilities(bridge) {
  const b = bridge || {};
  const canCheckAll = typeof b.checkApps === 'function';
  const canInstallApp = typeof b.installApp === 'function';
  const canOpenApp = typeof b.openApp === 'function';
  return {
    canCheckAll,
    canStatus: typeof b.appStatus === 'function',
    canCheck: canCheckAll || typeof b.appStatus === 'function' || typeof b.ghostlockStatus === 'function',
    canInstallApp,
    canInstall: canInstallApp || typeof b.installGhostlock === 'function',
    canOpenApp,
    canOpen: canOpenApp || typeof b.openGhostlock === 'function',
  };
}

/** 把原生 checkApps 的返回值整理成“包名 → 状态”的映射（也接受直接传数组） */
export function indexAppStatuses(res) {
  const list = Array.isArray(res) ? res : (res && Array.isArray(res.results) ? res.results : []);
  const map = {};
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const pkg = typeof item.packageName === 'string' ? item.packageName.trim() : '';
    if (!pkg) continue;
    map[pkg] = item;
  }
  return map;
}

/**
 * 根据一行应用的检测 / 操作状态，整理出要显示的内容（纯函数）。
 * row: { loaded, unsupported, installed, versionName, canInstallNow, busy, msg, msgError }
 */
export function buildEscAppView(app, row) {
  const r = row && typeof row === 'object' ? row : {};
  const base = {
    installed: false,
    versionName: '',
    canInstallNow: true,
    badge: '未检测',
    badgeState: 'idle',
    status: '等待自检…',
    msgError: false,
    canOpen: false,
  };
  if (r.unsupported) {
    return { ...base, unsupported: true, badge: '插件不支持', status: '当前原生插件不能按包名检测这个应用，请更新蓝皮本 APK 后再试。' };
  }
  if (r.loaded === false) return base;

  const installed = r.installed === true;
  const versionName = typeof r.versionName === 'string' ? r.versionName.trim() : '';
  const canInstallNow = r.canInstallNow !== false;
  const ver = versionName ? ` ${versionName}` : '';
  const badge = installed ? '已安装' : '未安装';
  const badgeState = installed ? 'ready' : 'empty';
  if (r.busy === 'install') {
    return {
      installed,
      versionName,
      canInstallNow,
      badge: installed ? badge : '安装中',
      badgeState: installed ? badgeState : 'loading',
      status: `正在把内置的 ${app.version} 安装包交给系统安装器…`,
      msgError: false,
      canOpen: false,
    };
  }
  if (r.busy === 'open') {
    return {
      installed,
      versionName,
      canInstallNow,
      badge,
      badgeState,
      status: `正在打开 ${app.name}…`,
      msgError: false,
      canOpen: false,
    };
  }
  if (r.msg) {
    return { installed, versionName, canInstallNow, badge, badgeState, status: r.msg, msgError: !!r.msgError, canOpen: installed };
  }
  if (installed) {
    const tail = app.builtin ? '点“打开”可直接启动；需要覆盖安装或修复时也可以点“安装”。' : '点“打开”可直接启动。';
    return {
      installed: true,
      versionName,
      canInstallNow,
      badge,
      badgeState,
      status: `已检测到 ${app.name}${ver}。${tail}`,
      msgError: false,
      canOpen: true,
    };
  }
  if (app.builtin) {
    const tail = canInstallNow ? '' : '（还没有允许蓝皮本安装未知应用，点“安装”后会先打开设置页。）';
    return {
      installed: false,
      versionName: '',
      canInstallNow,
      badge,
      badgeState,
      status: `没有检测到 ${app.packageName}。点“安装”会把内置的 ${app.version} 交给系统安装器，需要你在安装界面点“安装”确认。${tail}`,
      msgError: false,
      canOpen: false,
    };
  }
  return {
    installed: false,
    versionName: '',
    canInstallNow,
    badge,
    badgeState,
    status: `没有检测到 ${app.packageName}。这个应用没有内置安装包，请自行安装后点“自检”。`,
    msgError: false,
    canOpen: false,
  };
}

/** 提权面板里一行应用的 HTML（按钮靠事件委托处理） */
export function renderEscApp(app, view, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const tip = o.disabledTitle ? ` title="${esc(o.disabledTitle)}"` : '';
  const insDis = o.busy || o.canInstall === false;
  const openDis = o.busy || o.canOpen !== true;
  const buttons = [];
  if (app.builtin && !view.unsupported) { // 插件不支持检测的行不显示安装按钮（旧版插件只有 Ghostlock 的安装接口）
    const label = view.installed ? '重新安装' : '安装';
    buttons.push(`<button class="btn btn-primary btn-sm" type="button" data-esc="install" data-app="${esc(app.id)}"${insDis ? ` disabled${tip}` : ''}>${label}</button>`);
  }
  buttons.push(`<button class="btn btn-ghost btn-sm" type="button" data-esc="open" data-app="${esc(app.id)}"${openDis ? ` disabled${tip}` : ''}>打开</button>`);
  return `<article class="esc-app" data-app="${esc(app.id)}" data-state="${view.installed ? 'installed' : 'missing'}" data-busy="${o.busy ? 'true' : 'false'}">
  <div class="esc-app-main">
    <div class="esc-app-name">${esc(app.name)}<span class="ksu-badge esc-app-badge" data-state="${esc(view.badgeState)}">${esc(view.badge)}</span></div>
    <p class="esc-app-meta"><code>${esc(app.packageName)}</code> · ${app.builtin ? `内置 ${esc(app.version)}` : '仅检测'} · ${esc(app.note)}</p>
    <p class="esc-app-state${view.msgError ? ' is-error' : ''}">${esc(view.status)}</p>
  </div>
  <div class="esc-app-side">${buttons.join('')}</div>
</article>`;
}

/**
 * “提权面板”卡片：按包名一次性自检各提权 / Root 应用是否已安装，把内置安装包交给系统安装器，打开已安装的应用。
 * 不需要 root，也不会弹 su 授权框；只有安装系统安装器时会由用户点“安装”确认。
 */
export function initEscPanel() {
  const badge = $('#escBadge');
  const statusEl = $('#escStatus');
  const checkBtn = $('#escCheck');
  const listEl = $('#escList');
  if (!badge || !statusEl || !listEl) return null;

  const initialBridge = getBridge();
  const esc = {
    hasBridge: !!initialBridge,
    caps: escCapabilities(initialBridge),
    rows: {},
    busy: null, // { kind: 'install' | 'open', id }
    checking: false,
    epoch: 0,
    badge: '检测中…',
    badgeState: 'loading',
    status: '正在按包名自检已安装的应用…',
    statusError: false,
  };
  for (const app of ESC_APPS) {
    esc.rows[app.id] = { loaded: false, unsupported: false, installed: false, versionName: '', canInstallNow: true, busy: '', msg: '', msgError: false };
  }

  function syncBridge() {
    const bridge = getBridge();
    esc.hasBridge = !!bridge;
    esc.caps = escCapabilities(bridge);
    return bridge;
  }

  function showUnsupported() {
    esc.statusError = false;
    if (!esc.hasBridge) {
      esc.badge = '网页不可用';
      esc.badgeState = 'web';
      esc.status = ESC_WEB_TEXT;
    } else {
      esc.badge = '插件不支持';
      esc.badgeState = 'idle';
      esc.status = ESC_UNSUPPORTED_TEXT;
    }
  }

  function rowView(app) {
    const row = esc.rows[app.id];
    if (!esc.hasBridge) {
      return {
        installed: false,
        versionName: '',
        canInstallNow: false,
        badge: '网页不可用',
        badgeState: 'web',
        status: app.builtin ? `网页版不能检测或安装（内置 ${app.version}）。请用蓝皮本的安卓 APK 打开。` : '网页版不能检测。请用蓝皮本的安卓 APK 打开。',
        msgError: false,
        canOpen: false,
      };
    }
    if (!esc.caps.canCheck || row.unsupported) return buildEscAppView(app, { unsupported: true });
    return buildEscAppView(app, row);
  }

  function apply() {
    badge.textContent = esc.badge;
    badge.dataset.state = esc.badgeState;
    statusEl.textContent = esc.status;
    statusEl.classList.toggle('is-error', !!esc.statusError);
    const active = esc.hasBridge && esc.caps.canCheck;
    const locked = !!esc.busy || esc.checking;
    if (checkBtn) {
      checkBtn.disabled = !active || locked;
      checkBtn.title = !esc.hasBridge
        ? '网页版不能自检，请使用蓝皮本的安卓 APK'
        : !esc.caps.canCheck ? '当前原生插件不支持按包名自检，请更新 APK' : '';
    }
    listEl.innerHTML = ESC_APPS.map((app) => {
      const view = rowView(app);
      // 按钮被禁用时说明原因（网页版 / 正在处理 / 还没装）
      let disabledTitle = '';
      if (!esc.hasBridge) disabledTitle = '网页版不能检测或安装，请使用蓝皮本的安卓 APK';
      else if (locked) disabledTitle = '正在处理，请稍候';
      else if (view.canOpen !== true) disabledTitle = view.installed ? '当前原生插件不支持打开这个应用，请更新蓝皮本 APK' : `还没有检测到 ${app.name}，请先点“安装”或“自检”`;
      return renderEscApp(app, view, {
        busy: locked,
        // 旧版插件只有 installGhostlock：只有 Ghostlock 那一行能安装，其他内置应用不会误走 Ghostlock 的安装接口
        canInstall: active && (esc.caps.canInstallApp ? esc.caps.canInstall : app.id === 'ghostlock' && esc.caps.canInstall),
        canOpen: active && view.canOpen === true && (esc.caps.canOpenApp || app.id === 'ghostlock'),
        disabledTitle,
      });
    }).join('');
  }

  function applyCheckResults(map, full) {
    let checked = 0;
    let installedCount = 0;
    for (const app of ESC_APPS) {
      const row = esc.rows[app.id];
      const r = map && map[app.packageName];
      if (!r || typeof r !== 'object') {
        row.loaded = false;
        row.unsupported = true;
        row.installed = false;
        row.versionName = '';
        row.msg = '';
        row.msgError = false;
        continue;
      }
      checked++;
      row.unsupported = false;
      row.loaded = true;
      row.installed = r.installed === true;
      row.versionName = typeof r.versionName === 'string' ? r.versionName.trim() : '';
      row.canInstallNow = r.canInstall !== false && r.canInstallNow !== false;
      row.msg = '';
      row.msgError = false;
      if (row.installed) installedCount++;
    }
    esc.badge = '已自检';
    esc.badgeState = 'ready';
    esc.statusError = false;
    if (checked >= ESC_APPS.length) {
      esc.status = `自检完成：${ESC_APPS.length} 个应用里已安装 ${installedCount} 个（按包名检测，不弹 root 授权框）。`;
    } else {
      esc.status = `自检完成：已检测 ${checked} 个应用，其中已安装 ${installedCount} 个。当前原生插件只能检测其中一部分，更新蓝皮本 APK 后可检测全部 ${ESC_APPS.length} 个。`;
    }
    return { checked, installedCount, full };
  }

  async function refresh(opts = {}) {
    const quiet = !!opts.quiet;
    const bridge = syncBridge();
    if (esc.checking || esc.busy) { apply(); return; }
    if (!bridge || !esc.caps.canCheck) { showUnsupported(); apply(); return; }
    esc.checking = true;
    const epoch = esc.epoch;
    if (!quiet) {
      esc.badge = '检测中…';
      esc.badgeState = 'loading';
      esc.status = '正在按包名自检已安装的应用…';
      esc.statusError = false;
      apply();
    }
    const checkAll = esc.caps.canCheckAll;
    let map = null;
    let err = null;
    try {
      if (checkAll) {
        const res = await bridge.checkApps({ packages: ESC_APPS.map((a) => a.packageName) });
        if (res && res.ok === false) throw new Error((res.message && String(res.message)) || (res.error && String(res.error)) || '自检失败');
        map = indexAppStatuses(res);
      } else if (typeof bridge.ghostlockStatus === 'function') {
        // 旧版插件：只能查 Ghostlock，其余行标成“插件不支持”
        const st = await bridge.ghostlockStatus();
        map = { [GHOSTLOCK_PACKAGE]: st && typeof st === 'object' ? st : {} };
      } else {
        throw new Error('当前原生插件不支持按包名自检');
      }
    } catch (e) {
      err = e;
    }
    esc.checking = false;
    // 检测期间开始了安装/打开（或已经有更新的状态）：这次结果可能已经过时，丢弃
    if (esc.busy || epoch !== esc.epoch) { apply(); return; }
    if (err) {
      esc.badge = '自检失败';
      esc.badgeState = 'error';
      esc.status = `自检失败：${errorMessage(err)}`;
      esc.statusError = true;
      apply();
      return;
    }
    applyCheckResults(map, checkAll);
    apply();
  }

  async function install(id) {
    const app = findEscApp(id);
    if (!app || !app.builtin) return;
    const row = esc.rows[id];
    const bridge = syncBridge();
    if (!bridge || !esc.caps.canCheck) { showUnsupported(); apply(); return; }
    if (!esc.caps.canInstall) {
      esc.status = '当前原生插件不支持安装内置应用，请更新蓝皮本 APK 后再试。';
      esc.statusError = true;
      apply();
      return;
    }
    if (esc.busy || esc.checking) return;
    esc.epoch++;
    esc.busy = { kind: 'install', id };
    row.busy = 'install';
    row.msg = '';
    row.msgError = false;
    esc.status = `正在解出内置的 ${app.name}（${app.version}）安装包并调起系统安装器…`;
    esc.statusError = false;
    apply();
    try {
      let res;
      if (esc.caps.canInstallApp) res = await bridge.installApp({ app: id });
      else res = await bridge.installGhostlock(); // 旧版插件只有 Ghostlock
      esc.busy = null;
      row.busy = '';
      if (res && res.needsPermission) {
        const text = (res.message && String(res.message)) || ESC_NEED_PERMISSION_TEXT;
        row.canInstallNow = false;
        row.msg = text;
        row.msgError = false;
        esc.status = text;
        esc.statusError = false;
        apply();
        toast('请先允许蓝皮本安装未知应用');
        return;
      }
      if (res && res.ok === false) {
        const text = (res.message && String(res.message)) || `调起 ${app.name} 的系统安装器失败。`;
        row.msg = `安装${app.name}失败：${text}`;
        row.msgError = true;
        esc.status = row.msg;
        esc.statusError = true;
        apply();
        toast(`调起 ${app.name} 的安装器失败`);
        return;
      }
      row.msg = ESC_INSTALL_TEXT;
      row.msgError = false;
      esc.status = `已调起“${app.name}”的系统安装器：请在安装界面点“安装”确认，装好后回到这里点“自检”。`;
      esc.statusError = false;
      apply();
    } catch (err) {
      esc.busy = null;
      row.busy = '';
      row.msg = `安装${app.name}失败：${errorMessage(err)}`;
      row.msgError = true;
      esc.status = row.msg;
      esc.statusError = true;
      apply();
      toast('调起系统安装器失败');
    }
  }

  async function open(id) {
    const app = findEscApp(id);
    if (!app) return;
    const row = esc.rows[id];
    const bridge = syncBridge();
    if (!bridge || !esc.caps.canCheck) { showUnsupported(); apply(); return; }
    if (!esc.caps.canOpen) {
      esc.status = '当前原生插件不支持打开应用，请更新蓝皮本 APK 后再试。';
      esc.statusError = true;
      apply();
      return;
    }
    if (esc.busy || esc.checking) return;
    const canOpenThis = esc.caps.canOpenApp || app.id === 'ghostlock';
    if (!canOpenThis || !row.installed) return; // 按钮在未安装 / 旧插件时是禁用的，这里再挡一次
    esc.epoch++;
    esc.busy = { kind: 'open', id };
    row.busy = 'open';
    row.msg = '';
    row.msgError = false;
    esc.status = `正在打开 ${app.name}…`;
    esc.statusError = false;
    apply();
    try {
      let res;
      if (esc.caps.canOpenApp) res = await bridge.openApp({ packageName: app.packageName });
      else res = await bridge.openGhostlock();
      esc.busy = null;
      row.busy = '';
      if (res && (res.opened === false || res.installed === false)) {
        row.installed = false;
        row.versionName = '';
        row.msg = (res.message && String(res.message)) || `没有检测到 ${app.name}（或它已被停用），请先点“安装”或“自检”。`;
        row.msgError = true;
        esc.status = row.msg;
        esc.statusError = true;
        apply();
        toast(`没有检测到 ${app.name}`);
        return;
      }
      row.msg = app.openTip;
      row.msgError = false;
      esc.status = app.openTip;
      esc.statusError = false;
      apply();
    } catch (err) {
      esc.busy = null;
      row.busy = '';
      row.msg = `打开${app.name}失败：${errorMessage(err)}`;
      row.msgError = true;
      esc.status = row.msg;
      esc.statusError = true;
      apply();
      toast(`打开 ${app.name} 失败`);
    }
  }

  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-esc]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.esc === 'install') install(btn.dataset.app);
    else if (btn.dataset.esc === 'open') open(btn.dataset.app);
  });
  if (checkBtn) checkBtn.addEventListener('click', () => { refresh(); });

  // 从系统安装器 / 应用返回蓝皮本、以及每次切到“模块”分区时，都静默自检一次（不显示“检测中”）
  window.addEventListener('focus', () => { refresh({ quiet: true }); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh({ quiet: true });
  });
  window.addEventListener('lbp:tab', (e) => {
    if (!e || !e.detail || e.detail.name !== 'ksu') return;
    refresh({ quiet: true });
  });

  if (!esc.hasBridge || !esc.caps.canCheck) {
    showUnsupported();
    apply();
    return esc;
  }
  apply();
  refresh();
  return esc;
}

export function initKsu() {
  // 提权面板和 KSU 模块列表在同一个“模块”分区里；先初始化它（不依赖 root，元素不存在时自己返回）
  initEscPanel();

  const badge = $('#ksuBadge');
  const statusEl = $('#ksuStatus');
  const refreshBtn = $('#ksuRefresh');
  const listEl = $('#ksuList');
  const emptyEl = $('#ksuEmpty');
  const outputEl = $('#ksuOutput');
  if (!badge || !statusEl || !refreshBtn || !listEl || !emptyEl || !outputEl) return;

  const initialBridge = getBridge();
  const view = {
    hasBridge: !!initialBridge,
    canOpenWebUi: !!(initialBridge && typeof initialBridge.openWebUi === 'function'),
    modules: [],
    loaded: false,
    busy: false,
    autoTried: false,
    badge: '',
    badgeState: 'idle',
    status: '',
    statusError: false,
    empty: '',
  };

  function apply() {
    badge.textContent = view.badge;
    badge.dataset.state = view.badgeState;
    statusEl.textContent = view.status;
    statusEl.classList.toggle('is-error', !!view.statusError || view.badgeState === 'error');
    refreshBtn.disabled = !view.hasBridge || view.busy;
    listEl.innerHTML = view.modules.map((m) => renderModule(m, view)).join('');
    listEl.hidden = view.modules.length === 0;
    emptyEl.hidden = !view.empty;
    emptyEl.textContent = view.empty;
  }

  function showWeb() {
    view.hasBridge = false;
    view.modules = [];
    view.empty = '';
    view.badge = '网页不可用';
    view.badgeState = 'web';
    view.status = '当前是网页环境，没有原生桥接，无法读取 /data/adb/modules。请在手机上安装蓝皮本的安卓 APK，并用 Root（su）授权后再使用这个分区。';
    view.statusError = false;
  }

  function setLoaded(next) {
    view.badge = next.badge;
    view.badgeState = next.badgeState;
    view.status = next.status;
    view.statusError = !!next.statusError;
    view.empty = next.empty || '';
    view.modules = next.modules || [];
  }

  async function refresh() {
    const bridge = getBridge();
    if (!bridge) {
      showWeb();
      apply();
      return;
    }
    if (view.busy) return;
    view.hasBridge = true;
    view.canOpenWebUi = typeof bridge.openWebUi === 'function';
    view.busy = true;
    view.modules = [];
    view.empty = '';
    view.badge = '读取中…';
    view.badgeState = 'loading';
    view.status = '正在读取模块列表…（第一次会弹出 su 授权框，请点“允许”）';
    view.statusError = false;
    apply();

    let next;
    try {
      if (typeof bridge.run !== 'function') throw new Error('当前版本的原生插件不支持执行命令');
      const res = await runRoot(bridge, buildListScript(), 60000);
      const parsed = parseModuleList(res.stdout);
      if (!parsed.ok) throw new Error(parsed.error || '没有读到模块列表');
      next = buildListView(parsed);
    } catch (err) {
      next = {
        badge: '读取失败', badgeState: 'error',
        status: `读取模块失败：${errorMessage(err)}`, statusError: true, modules: [], empty: '',
      };
    }
    view.busy = false;
    view.loaded = true;
    setLoaded(next);
    apply();
  }

  async function openWebUi(bridge, module) {
    if (typeof bridge.openWebUi !== 'function') {
      toast('当前原生插件不支持打开 WebUI，请更新 APK');
      return;
    }
    view.busy = true;
    view.status = `正在打开「${module.name}」的 WebUI…`;
    view.statusError = false;
    apply();
    try {
      await bridge.openWebUi({
        moduleId: module.id,
        name: module.name,
        version: module.version,
        versionCode: module.versionCode,
        author: module.author,
        description: module.description,
      });
    } catch (err) {
      view.busy = false;
      view.status = `打开「${module.name}」的 WebUI 失败：${errorMessage(err)}`;
      view.statusError = true;
      apply();
      toast('打开模块 WebUI 失败');
      return;
    }
    view.busy = false;
    // 页面已经盖在应用上面了，恢复列表状态即可
    view.status = `已打开「${module.name}」的 WebUI，按返回键回到这里。`;
    view.statusError = false;
    apply();
  }

  async function doAction(module, action) {
    const bridge = getBridge();
    if (!bridge || typeof bridge.run !== 'function') {
      toast('当前版本的原生插件不支持模块管理');
      return;
    }
    let script;
    try {
      script = buildModuleActionScript(module.id, action);
    } catch (err) {
      toast(errorMessage(err));
      return;
    }
    view.busy = true;
    view.statusError = false;
    view.status = action === 'action' ? `正在运行「${module.name}」的 action.sh…` : `正在处理「${module.name}」…`;
    apply();

    try {
      const res = await runRoot(bridge, script, action === 'action' ? 60000 : 30000);
      const parsed = parseActionOutput(res, action);
      if (action === 'action') {
        outputEl.hidden = false;
        outputEl.textContent = `$ sh action.sh · ${module.name}\n${parsed.text}`;
        outputEl.classList.toggle('is-error', parsed.isError);
        view.busy = false;
        await refresh();
        if (parsed.isError) {
          view.status = `运行「${module.name}」的 action.sh 失败（退出码 ${parsed.code}）`;
          view.statusError = true;
          apply();
          toast('action.sh 执行失败');
        } else {
          toast('action.sh 执行完成');
        }
        return;
      }
      if (!parsed.ok) throw new Error(parsed.text || '操作没有成功');
      const done = DONE_TEXT[action] || '操作完成';
      view.busy = false;
      await refresh();
      toast(action === 'unremove' ? `${done}「${module.name}」` : `${done}「${module.name}」，重启后生效`);
    } catch (err) {
      view.busy = false;
      const msg = errorMessage(err);
      if (action === 'action') {
        outputEl.hidden = false;
        outputEl.textContent = `$ sh action.sh · ${module.name}\n执行失败：${msg}`;
        outputEl.classList.add('is-error');
      }
      view.status = action === 'action' ? `运行 action.sh 失败：${msg}` : `操作失败：${msg}`;
      view.statusError = true;
      apply();
      toast(action === 'action' ? 'action.sh 执行失败' : '操作失败');
    }
  }

  refreshBtn.addEventListener('click', () => { refresh(); });

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || view.busy || btn.disabled) return;
    const module = view.modules.find((m) => m.id === btn.dataset.id);
    if (!module) return;
    const action = btn.dataset.action;
    if (action === 'webui') {
      if (!canRunModuleTools(module)) return;
      await openWebUi(getBridge(), module);
      return;
    }
    if (action === 'action' && !(module.hasAction && canRunModuleTools(module))) return;
    if (action === 'remove') {
      const ok = await confirmDialog({
        title: `删除模块「${module.name}」？`,
        message: `会在 ${KSU_ROOT_DIR}/${module.id} 里写入 remove 标记，下次重启后由 KernelSU 删除整个模块目录。重启前模块还在，也可以在这里点“取消删除”。`,
        confirmText: '标记删除',
        danger: true,
      });
      if (!ok) return;
    }
    await doAction(module, action);
  });

  // 切到“模块”分区时才第一次读取，避免一打开蓝皮本就弹 su 授权框；键盘切换和地址栏 #ksu 也能触发
  window.addEventListener('lbp:tab', (e) => {
    if (!e || !e.detail || e.detail.name !== 'ksu') return;
    if (view.autoTried) return;
    view.autoTried = true;
    refresh();
  });

  if (!view.hasBridge) showWeb();
  else {
    view.badge = '未读取';
    view.badgeState = 'idle';
    view.status = '点“刷新模块”读取已安装的 KSU 模块。第一次操作会弹出 su 授权框，请点“允许”。';
  }
  apply();

  const panel = $('#panel-ksu');
  if (panel && !panel.hidden && view.hasBridge && !view.autoTried) {
    view.autoTried = true;
    refresh();
  }
}
