// “防格机守护”卡片：蓝皮本内置的 KernelSU / APatch 模块（id: fanggeji），由这里用 root 自助安装到
// /data/adb/modules_update/fanggeji（重启后生效）、检测运行状态、卸载。
// 模块脚本来源：android-native/fanggeji/ → js/fanggeji-files.js（scripts/build-fanggeji.mjs 生成）。
// 这是启发式防护（看命令行和脚本文字），不能替代备份，也不能保证 100% 拦下所有格机手段。

import { $, toast, confirmDialog } from './util.js';
import { getBridge } from './shell.js';
import { runRoot, errorMessage } from './ksu.js';
import { FANGGEJI_VERSION, FANGGEJI_FILES } from './fanggeji-files.js';

export const FANGGEJI_ID = 'fanggeji';
export const FANGGEJI_DIR = '/data/adb/modules/fanggeji';
export const FANGGEJI_UPDATE_DIR = '/data/adb/modules_update/fanggeji';
export const FANGGEJI_STATE_DIR = '/data/adb/fanggeji';
export const FANGGEJI_WEB_TEXT = '当前是网页环境，没有原生桥接，不能安装或检测防格机模块。请在手机上安装蓝皮本的安卓 APK 后使用。';
export const FANGGEJI_NO_ADB_TEXT = '没有找到 /data/adb：这台手机可能还没有安装 KernelSU / APatch（或还没有 root）。防格机守护是 KSU / APatch 模块，需要先装好并激活 KernelSU 或 APatch。';

/** UTF-8 文本 → base64（浏览器和 Node 都有 btoa / TextEncoder） */
export function toBase64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** 安装 / 更新的 root 脚本：把模块文件写到 modules_update/fanggeji，重启后由 KernelSU / APatch 接管 */
export function buildInstallScript(files = FANGGEJI_FILES) {
  const lines = [];
  lines.push('set -e');
  lines.push(`DIR=${FANGGEJI_UPDATE_DIR}`);
  lines.push('if [ ! -d /data/adb ]; then echo "__LBP_FG_ERR__=没有找到 /data/adb，请先安装并激活 KernelSU 或 APatch"; echo "__LBP_FG_DONE__=0"; exit 0; fi');
  lines.push('rm -rf "$DIR"');
  lines.push('mkdir -p "$DIR"');
  for (const f of files) {
    lines.push(`base64 -d > "$DIR/${f.path}" <<'LBP_FG_EOF'`);
    lines.push(toBase64(f.content));
    lines.push('LBP_FG_EOF');
    lines.push(`chmod ${f.mode} "$DIR/${f.path}"`);
  }
  lines.push('rm -f "$DIR/disable" "$DIR/remove"');
  // 旧版本已在 /data/adb/modules 里时标一个 update，重启后由 KernelSU / APatch 用 modules_update 里的新版本替换
  lines.push(`if [ -d "${FANGGEJI_DIR}" ]; then : > "${FANGGEJI_DIR}/update" 2>/dev/null || true; fi`);
  lines.push('restorecon -R "$DIR" >/dev/null 2>&1 || chcon -R u:object_r:adb_data_file:s0 "$DIR" >/dev/null 2>&1 || true');
  lines.push('echo "__LBP_FG_ERR__="');
  lines.push('echo "__LBP_FG_DONE__=1"');
  return lines.join('\n') + '\n';
}

/** 卸载的 root 脚本：删掉模块目录；正在跑的守护脚本发现目录不见了会自己退出 */
export function buildRemoveScript() {
  return [
    `rm -rf "${FANGGEJI_DIR}" "${FANGGEJI_UPDATE_DIR}"`,
    'echo "__LBP_FG_REMOVED__=1"',
  ].join('\n') + '\n';
}

/** 检测状态的 root 脚本：输出 __LBP_FG_*__ 标记行，以及最近几行日志 */
export function buildStatusScript() {
  return [
    'M=/data/adb/modules/fanggeji',
    'U=/data/adb/modules_update/fanggeji',
    'S=/data/adb/fanggeji',
    'ADB=0; [ -d /data/adb ] && ADB=1',
    'INS=0; [ -d "$M" ] && INS=1',
    'PEN=0; [ -d "$U" ] && PEN=1',
    'DIS=0; [ -f "$M/disable" ] && DIS=1',
    'REM=0; [ -f "$M/remove" ] && REM=1',
    'echo "__LBP_FG_ADB__=$ADB"',
    'echo "__LBP_FG_INSTALLED__=$INS"',
    'echo "__LBP_FG_PENDING__=$PEN"',
    'echo "__LBP_FG_DISABLED__=$DIS"',
    'echo "__LBP_FG_REMOVE__=$REM"',
    'VER=""',
    'if [ -f "$U/module.prop" ]; then VER=$(grep "^version=" "$U/module.prop" 2>/dev/null | head -n 1 | cut -d= -f2-); fi',
    'if [ -z "$VER" ] && [ -f "$M/module.prop" ]; then VER=$(grep "^version=" "$M/module.prop" 2>/dev/null | head -n 1 | cut -d= -f2-); fi',
    'echo "__LBP_FG_VERSION__=$VER"',
    'RUN=0',
    // 注意：这里的路径要拆成两段字符串拼起来，否则本脚本自己的 sh -c 命令行里就带着完整路径，会被自己匹配到
    'NEEDLE="/data/adb/modules/fanggeji/serv""ice.sh"',
    'ME=$$',
    'for p in /proc/[0-9]*; do',
    '  [ "${p#/proc/}" = "$ME" ] && continue',
    '  [ -r "$p/cmdline" ] || continue',
    '  c=$(tr "\\0" " " < "$p/cmdline" 2>/dev/null)',
    '  case "$c" in *"$NEEDLE"*) RUN=1 ;; esac',
    'done',
    'echo "__LBP_FG_RUNNING__=$RUN"',
    'echo "__LBP_FG_LOG_BEGIN__"',
    'tail -n 8 "$S/guard.log" 2>/dev/null || true',
    'echo "__LBP_FG_LOG_END__"',
    'echo "__LBP_FG_QUARANTINE_BEGIN__"',
    'tail -n 5 "$S/quarantine.log" 2>/dev/null || true',
    'echo "__LBP_FG_QUARANTINE_END__"',
  ].join('\n') + '\n';
}

/** 解析检测脚本的输出（纯函数） */
export function parseFanggejiStatus(stdout) {
  const text = String(stdout == null ? '' : stdout);
  const status = {
    adb: false,
    installed: false,
    pending: false,
    disabled: false,
    remove: false,
    running: false,
    version: '',
    log: [],
    quarantine: [],
  };
  let block = '';
  for (const raw of text.split(/\r?\n/)) {
    if (raw === '__LBP_FG_LOG_BEGIN__') { block = 'log'; continue; }
    if (raw === '__LBP_FG_LOG_END__') { block = ''; continue; }
    if (raw === '__LBP_FG_QUARANTINE_BEGIN__') { block = 'quarantine'; continue; }
    if (raw === '__LBP_FG_QUARANTINE_END__') { block = ''; continue; }
    const m = /^__LBP_FG_([A-Z_]+)__=(.*)$/.exec(raw);
    if (m) {
      const key = m[1];
      const val = m[2].trim();
      if (key === 'ADB') status.adb = val === '1';
      else if (key === 'INSTALLED') status.installed = val === '1';
      else if (key === 'PENDING') status.pending = val === '1';
      else if (key === 'DISABLED') status.disabled = val === '1';
      else if (key === 'REMOVE') status.remove = val === '1';
      else if (key === 'RUNNING') status.running = val === '1';
      else if (key === 'VERSION') status.version = val;
      continue;
    }
    if (block === 'log' && raw.trim()) status.log.push(raw);
    else if (block === 'quarantine' && raw.trim()) status.quarantine.push(raw);
  }
  return status;
}

/** 解析安装脚本的输出：{ done, error }（纯函数） */
export function parseFanggejiInstall(stdout) {
  const text = String(stdout == null ? '' : stdout);
  const done = /^__LBP_FG_DONE__=1$/m.test(text);
  const err = (/^__LBP_FG_ERR__=(.*)$/m.exec(text) || [])[1] || '';
  return { done, error: err.trim() };
}

/** 根据检测结果整理卡片要显示的内容（纯函数） */
export function buildFanggejiView(status, flags = {}) {
  const s = status && typeof status === 'object' ? status : {};
  const base = { canInstall: false, canRemove: false, canCheck: false, installed: false, pending: false, version: '' };
  if (flags.hasBridge === false) {
    return { ...base, badge: '网页不可用', badgeState: 'web', status: FANGGEJI_WEB_TEXT, canCheck: false };
  }
  if (!s.adb) {
    return { ...base, badge: '未发现 KSU', badgeState: 'empty', status: FANGGEJI_NO_ADB_TEXT, canCheck: true };
  }
  const version = typeof s.version === 'string' && s.version.trim() ? s.version.trim() : FANGGEJI_VERSION;
  const installed = s.installed === true;
  const pending = s.pending === true;
  if (pending) {
    const verb = installed ? '更新' : '安装';
    return {
      canInstall: true, canRemove: true, canCheck: true, installed, pending: true, version,
      badge: '待重启生效',
      badgeState: 'empty',
      status: `防格机守护 ${version} 已写入 /data/adb/modules_update（${verb}完成），重启手机后生效。重启前，旧版本（如果已装）仍在运行。`,
    };
  }
  if (installed) {
    if (s.remove) {
      return {
        canInstall: true, canRemove: true, canCheck: true, installed: true, pending: false, version,
        badge: '待删除',
        badgeState: 'empty',
        status: `防格机守护 ${version} 已标记为待删除，重启手机后会被移除；也可以直接点“卸载”。`,
      };
    }
    if (s.disabled) {
      return {
        canInstall: true, canRemove: true, canCheck: true, installed: true, pending: false, version,
        badge: '已停用',
        badgeState: 'empty',
        status: `防格机守护 ${version} 已安装，但模块里有 disable 文件（被停用了），守护进程不会运行。点“重新安装 / 更新”可以重新启用。`,
      };
    }
    if (s.running) {
      return {
        canInstall: true, canRemove: true, canCheck: true, installed: true, pending: false, version,
        badge: '已安装',
        badgeState: 'ready',
        status: `防格机守护 ${version} 已安装并启用，守护进程正在运行：每 1 秒检查一次写块设备 / 临时目录可执行文件的进程，每 2 秒检查一次危险命令，每 60 秒扫描一次其他模块的脚本。日志在 /data/adb/fanggeji/guard.log。`,
      };
    }
    return {
      canInstall: true, canRemove: true, canCheck: true, installed: true, pending: false, version,
      badge: '未运行',
      badgeState: 'empty',
      status: `防格机守护 ${version} 已安装并启用，但现在没检测到守护进程。刚开机时可能还没启动，稍等几秒再点“检测”；如果一直没运行，点“重新安装 / 更新”后重启手机。`,
    };
  }
  return {
    canInstall: true, canRemove: false, canCheck: true, installed: false, pending: false, version,
    badge: '未安装',
    badgeState: 'empty',
    status: `还没有安装防格机守护。点“安装防格机”自助写入模块（需要 root，第一次会弹 su 授权框），装好后重启手机生效。`,
  };
}

/**
 * “防格机守护”卡片：检测 / 自助安装 / 卸载蓝皮本内置的 fanggeji 模块。
 * 这些操作都要走 root（bridge.run mode=root），第一次会弹 su 授权框；不依赖 Shizuku / Stellar。
 */
export function initFanggeji() {
  const card = $('#fgCard');
  if (!card) return null;
  const badge = $('#fgBadge');
  const statusEl = $('#fgStatus');
  const installBtn = $('#fgInstall');
  const checkBtn = $('#fgCheck');
  const removeBtn = $('#fgRemove');
  const logEl = $('#fgLog');
  if (!badge || !statusEl || !installBtn || !checkBtn || !removeBtn) return null;
  const installLabel = installBtn.querySelector('span');

  const fg = {
    hasBridge: !!getBridge(),
    status: null,
    view: null,
    busy: false,
    epoch: 0,
    message: '',
    messageError: false,
  };

  function apply() {
    fg.hasBridge = !!getBridge();
    const view = buildFanggejiView(fg.status || {}, { hasBridge: fg.hasBridge });
    fg.view = view;
    badge.textContent = view.badge;
    badge.dataset.state = view.badgeState;
    statusEl.textContent = fg.busy && fg.message ? fg.message : (fg.messageError && fg.message ? fg.message : view.status);
    statusEl.classList.toggle('is-error', !fg.busy && fg.messageError);
    const active = fg.hasBridge;
    installBtn.disabled = !active || fg.busy || !view.canInstall;
    checkBtn.disabled = !active || fg.busy || !view.canCheck;
    removeBtn.disabled = !active || fg.busy || !view.canRemove;
    if (installLabel) installLabel.textContent = view.installed || view.pending ? '重新安装 / 更新' : '安装防格机';
    installBtn.title = !active ? '网页版不能安装模块，请使用蓝皮本的安卓 APK' : !view.canInstall ? '需要先安装并激活 KernelSU / APatch' : '';
    checkBtn.title = !active ? '网页版不能检测模块' : '';
    removeBtn.title = !active ? '网页版不能卸载模块' : !view.canRemove ? '还没有安装防格机守护' : '';
    if (logEl) {
      const lines = [];
      const st = fg.status;
      if (st && st.quarantine.length) lines.push('隔离记录（最近 5 条）', ...st.quarantine);
      if (st && st.log.length) lines.push('守护日志（最近 8 条）', ...st.log);
      logEl.hidden = lines.length === 0;
      logEl.textContent = lines.join('\n');
    }
  }

  async function refresh(opts = {}) {
    const quiet = !!opts.quiet;
    const bridge = getBridge();
    fg.hasBridge = !!bridge;
    if (!bridge) { apply(); return; }
    if (fg.busy) return;
    fg.busy = true;
    fg.message = quiet ? '' : '正在通过 root 检测防格机守护…';
    fg.messageError = false;
    if (!quiet) apply();
    const epoch = fg.epoch;
    try {
      const res = await runRoot(bridge, buildStatusScript(), 30000);
      if (epoch !== fg.epoch) return; // 期间开始了安装 / 卸载：这次结果作废
      fg.status = parseFanggejiStatus(res.stdout);
      fg.message = '';
      fg.messageError = false;
    } catch (err) {
      if (epoch !== fg.epoch) return;
      fg.message = `检测防格机守护失败：${errorMessage(err)}`;
      fg.messageError = true;
    } finally {
      fg.busy = false;
      apply();
    }
  }

  async function install() {
    const bridge = getBridge();
    fg.hasBridge = !!bridge;
    if (!bridge || fg.busy) { apply(); return; }
    const view = fg.view || buildFanggejiView(fg.status || {}, { hasBridge: fg.hasBridge });
    if (!view.canInstall) { apply(); return; }
    fg.epoch++;
    fg.busy = true;
    fg.message = '正在把内置的防格机守护写入模块目录（需要 root，第一次会弹 su 授权框）…';
    fg.messageError = false;
    apply();
    try {
      const res = await runRoot(bridge, buildInstallScript(), 45000);
      const parsed = parseFanggejiInstall(res.stdout);
      if (!parsed.done) throw new Error(parsed.error || '写入模块失败');
      fg.message = '';
      fg.messageError = false;
      fg.busy = false;
      // 立即再检测一次（不弹提示），把状态刷新成“待重启生效”
      await refresh({ quiet: true });
      if (!fg.messageError) toast('防格机守护已写入，重启后生效');
      return;
    } catch (err) {
      fg.message = `安装防格机守护失败：${errorMessage(err)}`;
      fg.messageError = true;
      toast('安装防格机守护失败');
    }
    fg.busy = false;
    apply();
  }

  async function remove() {
    const bridge = getBridge();
    fg.hasBridge = !!bridge;
    if (!bridge || fg.busy) { apply(); return; }
    const view = fg.view || buildFanggejiView(fg.status || {}, { hasBridge: fg.hasBridge });
    if (!view.canRemove) { apply(); return; }
    const ok = await confirmDialog({
      title: '卸载防格机守护？',
      message: '会删除 /data/adb/modules/fanggeji 和 /data/adb/modules_update/fanggeji；正在运行的守护进程会在几秒内自己退出。防格机守护是蓝皮本内置模块，之后可以随时重新安装。',
      confirmText: '卸载',
      danger: true,
    });
    if (!ok) return;
    fg.epoch++;
    fg.busy = true;
    fg.message = '正在卸载防格机守护…';
    fg.messageError = false;
    apply();
    try {
      await runRoot(bridge, buildRemoveScript(), 30000);
      fg.message = '';
      fg.messageError = false;
      fg.busy = false;
      await refresh({ quiet: true });
      if (!fg.messageError) toast('已卸载防格机守护');
      return;
    } catch (err) {
      fg.message = `卸载防格机守护失败：${errorMessage(err)}`;
      fg.messageError = true;
      toast('卸载防格机守护失败');
    }
    fg.busy = false;
    apply();
  }

  installBtn.addEventListener('click', () => { install(); });
  checkBtn.addEventListener('click', () => { refresh(); });
  removeBtn.addEventListener('click', () => { remove(); });

  apply();
  return fg;
}
