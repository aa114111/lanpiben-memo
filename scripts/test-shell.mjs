// “命令”分区（Stellar / Shizuku / Root + .sh 脚本）测试：
// 状态判断、执行方式选择、命令/脚本校验、输出整理，以及无桥接和有桥接（模拟插件）时的界面行为。
// 运行：node scripts/test-shell.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

let failed = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}`); failed++; }
}

// 代码里会对预期内的错误调用 console.error，测试期间先静音，避免输出刷屏
const realConsoleError = console.error.bind(console);
const mute = () => { console.error = () => {}; };
const unmute = () => { console.error = realConsoleError; };

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
vc.on('error', (...args) => problems.push(args.join(' ')));

const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
window.scrollTo = () => {};
globalThis.window = window;
globalThis.document = window.document;

const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeout = 3000) {
  const start = Date.now();
  for (;;) {
    let ok = false;
    try { ok = await fn(); } catch (_) { ok = false; }
    if (ok) return;
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`);
    await sleep(20);
  }
}

const shell = await import(pathToFileURL(join(ROOT, 'js', 'shell.js')).href);
const {
  initShell, normalizeStatus, canRunWith, validateCommand, validateScript, readFileText,
  formatResult, formatVia, getBridge, SHELL_PRESETS, SHELL_MODES, SHELL_SCRIPT_MAX, SHELL_COMMAND_MAX,
} = shell;

/* ---------- 纯函数 ---------- */
console.log('状态整理：没有桥接 / 旧版插件形状');
const web = normalizeStatus(null, false);
check('没有桥接时是网页不可用（不能授权、不能执行）', web.state === 'web' && web.hasBridge === false && !web.canAuth && !web.canRun);
check('网页不可用的说明提到 Stellar / Shizuku / su', web.status.includes('原生桥接') && web.status.includes('Stellar') && web.status.includes('Shizuku') && web.status.includes('su'));
check('网页环境任何执行方式都不能用', SHELL_MODES.every((m) => canRunWith(web, m.id) === false));

const ns = (r) => normalizeStatus(r, true);
const legacyNotInstalled = ns({ installed: false });
check('旧版形状：未安装 Shizuku', legacyNotInstalled.state === 'not_installed' && !legacyNotInstalled.canAuth && !legacyNotInstalled.canRun);
const legacyNotRunning = ns({ installed: true, binderAlive: false });
check('旧版形状：Shizuku 未运行', legacyNotRunning.state === 'not_running' && legacyNotRunning.label === '服务未运行' && !legacyNotRunning.canRun);
const legacyDenied = ns({ installed: true, binderAlive: true, granted: false });
check('旧版形状：运行但未授权（可申请 Shizuku 授权，自动方式不能执行）',
  legacyDenied.state === 'denied' && legacyDenied.canAuth && legacyDenied.authProvider === 'shizuku'
  && legacyDenied.status.includes('申请 Shizuku 授权') && !canRunWith(legacyDenied, 'auto') && !canRunWith(legacyDenied, 'shizuku'));
const legacyGranted = ns({ installed: true, binderAlive: true, granted: true, uid: 2000 });
check('旧版形状：已授权（Shizuku，shell 身份）',
  legacyGranted.state === 'granted' && !legacyGranted.canAuth && legacyGranted.canRun && legacyGranted.provider === 'shizuku'
  && legacyGranted.status.includes('Shizuku') && legacyGranted.status.includes('uid 2000（shell）'));
check('旧版形状缺字段时按未安装处理', ns({}).state === 'not_installed' && ns(null).state === 'not_installed');

console.log('状态整理：Stellar / Shizuku / Root');
const off = { installed: false, alive: false, granted: false, uid: -1 };
const stellarRoot = ns({ provider: 'stellar', stellar: { installed: true, alive: true, granted: true, uid: 0 }, shizuku: off, suFound: false, rootVerified: false });
check('Stellar 已授权且以 root 运行：显示 Stellar 和 uid 0（root）',
  stellarRoot.state === 'granted' && stellarRoot.provider === 'stellar' && stellarRoot.isRoot === true
  && stellarRoot.status.includes('Stellar') && stellarRoot.status.includes('uid 0（root）') && stellarRoot.canRun && !stellarRoot.canAuth);
check('Stellar 已授权时三种方式都可用（auto / stellar / root 通过，shizuku 不行）',
  canRunWith(stellarRoot, 'auto') && canRunWith(stellarRoot, 'stellar') && canRunWith(stellarRoot, 'root') && !canRunWith(stellarRoot, 'shizuku'));

const shizukuShell = ns({ provider: 'shizuku', stellar: off, shizuku: { installed: true, alive: true, granted: true, uid: 2000 }, suFound: false, rootVerified: false });
check('Shizuku 已授权：显示 Shizuku 和 uid 2000（shell），不是 root',
  shizukuShell.state === 'granted' && shizukuShell.provider === 'shizuku' && shizukuShell.isRoot === false
  && shizukuShell.status.includes('Shizuku') && shizukuShell.status.includes('uid 2000（shell）'));
check('Shizuku 已授权时 auto / shizuku / root 通过，stellar 不行',
  canRunWith(shizukuShell, 'auto') && canRunWith(shizukuShell, 'shizuku') && canRunWith(shizukuShell, 'root') && !canRunWith(shizukuShell, 'stellar'));

const stellarDenied = ns({ provider: 'stellar', stellar: { installed: true, alive: true, granted: false, uid: -1 }, shizuku: off, suFound: false });
check('Stellar 运行但未授权：可以申请 Stellar 授权，自动方式不能执行',
  stellarDenied.state === 'denied' && stellarDenied.canAuth && stellarDenied.authProvider === 'stellar'
  && stellarDenied.status.includes('申请 Stellar 授权') && !stellarDenied.canRun && !canRunWith(stellarDenied, 'auto') && !canRunWith(stellarDenied, 'stellar'));
check('未授权但切到 Root 方式可以尝试', canRunWith(stellarDenied, 'root'));

const deniedWithSu = ns({ provider: 'stellar', stellar: { installed: true, alive: true, granted: false, uid: -1 }, shizuku: off, suFound: true });
check('未授权但检测到 su：自动方式可以走 Root', canRunWith(deniedWithSu, 'auto') && canRunWith(deniedWithSu, 'root') && !canRunWith(deniedWithSu, 'stellar'));
check('未授权但检测到 su 时仍可申请授权', deniedWithSu.state === 'denied' && deniedWithSu.canAuth && deniedWithSu.status.includes('su'));

const bothGranted = ns({
  provider: 'shizuku',
  stellar: { installed: true, alive: true, granted: true, uid: 0 },
  shizuku: { installed: true, alive: true, granted: true, uid: 2000 },
});
check('Stellar 和 Shizuku 都已授权时优先用 Stellar', bothGranted.provider === 'stellar' && bothGranted.isRoot === true && bothGranted.status.includes('Stellar'));

const stellarAliveShizukuGranted = ns({
  stellar: { installed: true, alive: true, granted: false, uid: -1 },
  shizuku: { installed: true, alive: true, granted: true, uid: 2000 },
});
check('Stellar 在运行未授权、Shizuku 已授权：选已授权的 Shizuku',
  stellarAliveShizukuGranted.state === 'granted' && stellarAliveShizukuGranted.provider === 'shizuku' && !stellarAliveShizukuGranted.canAuth);

const rootOnly = ns({ provider: '', stellar: off, shizuku: off, suFound: true, rootVerified: false });
check('没有 Stellar / Shizuku 但检测到 su：仅有 Root，可用',
  rootOnly.state === 'root_only' && rootOnly.label === '仅有 Root' && rootOnly.canRun && !rootOnly.canAuth
  && canRunWith(rootOnly, 'auto') && canRunWith(rootOnly, 'root') && !canRunWith(rootOnly, 'stellar') && !canRunWith(rootOnly, 'shizuku'));

const rootVerifiedOnly = ns({ provider: '', stellar: off, shizuku: off, suFound: false, rootVerified: true });
check('之前用 su 验证过 root（即使这次没探测到 su）：仍有 Root', rootVerifiedOnly.state === 'root_only' && rootVerifiedOnly.canRun && rootVerifiedOnly.status.includes('root'));

const notRunning = ns({ provider: 'stellar', stellar: { installed: true, alive: false, granted: false, uid: -1 }, shizuku: off, suFound: false });
check('装了 Stellar 但没运行：提示去启动，自动方式不能用',
  notRunning.state === 'not_running' && notRunning.label === '服务未运行' && notRunning.status.includes('Stellar') && !notRunning.canRun && !notRunning.canAuth);
check('服务没运行时切到 Root 仍可尝试', canRunWith(notRunning, 'root') && !canRunWith(notRunning, 'stellar'));

const notRunningBoth = ns({ stellar: { installed: true, alive: false }, shizuku: { installed: true, alive: false }, suFound: false });
check('Stellar 和 Shizuku 都装了但都没运行：说明里两个都提到', notRunningBoth.state === 'not_running' && notRunningBoth.status.includes('Stellar') && notRunningBoth.status.includes('Shizuku'));

const nothing = ns({ provider: '', stellar: off, shizuku: off, suFound: false, rootVerified: false });
check('什么都没装：未安装 Stellar / Shizuku，自动方式不能用',
  nothing.state === 'not_installed' && nothing.label === '未安装 Stellar / Shizuku' && !nothing.canRun && !nothing.canAuth
  && nothing.status.includes('roro.stellar.manager') && nothing.status.includes('moe.shizuku.privileged.api'));
check('未 root 的设备上 Root 模式仍允许尝试（由插件给出明确的找不到 su 错误）', canRunWith(nothing, 'root'));

console.log('命令 / 脚本校验与输出整理');
check('空命令被拒绝', !validateCommand('   ').ok && validateCommand('').ok === false);
check('命令去掉首尾空白', validateCommand('  getprop ro.product.model  ').command === 'getprop ro.product.model');
check('超过 500 字的命令被拒绝', !validateCommand('a'.repeat(SHELL_COMMAND_MAX + 1)).ok && validateCommand('a'.repeat(SHELL_COMMAND_MAX)).ok);

check('空脚本被拒绝', !validateScript('').ok && !validateScript('  \n\t ').ok && !validateScript(null).ok);
check('脚本去掉开头的 UTF-8 BOM', validateScript('\uFEFFecho hi\n').ok && validateScript('\uFEFFecho hi\n').script === 'echo hi\n');
check('脚本里的 CRLF / CR 换行统一成 LF', validateScript('echo a\r\necho b\recho c\r\n').script === 'echo a\necho b\necho c\n');
check('64 KB 以内的脚本通过（按 UTF-8 字节算）', validateScript(`echo ${'a'.repeat(SHELL_SCRIPT_MAX - 6)}\n`).ok === true);
check('字符数没超但 UTF-8 字节超过 64 KB 的中文脚本被拒绝', !validateScript('中'.repeat(21846)).ok && validateScript('中'.repeat(21845)).ok);
const tooBig = validateScript('a'.repeat(SHELL_SCRIPT_MAX + 1));
check('超过 64 KB 的脚本被拒绝并说明大小', !tooBig.ok && tooBig.error.includes('64 KB') && tooBig.error.includes('脚本太大'));

const okRes = formatResult({ code: 0, stdout: 'Pixel 9\n', stderr: '', timedOut: false });
check('正常输出去掉尾部空行，不算错误', okRes.text === 'Pixel 9' && okRes.isError === false);
check('成功但没有输出时给出提示', formatResult({ code: 0, stdout: '', stderr: '' }).text === '（命令没有输出）');
const bad = formatResult({ code: 127, stdout: '部分输出', stderr: 'sh: badcmd: not found', timedOut: false });
check('stderr 与退出码都会显示并标为错误', bad.isError && bad.text.includes('部分输出') && bad.text.includes('[stderr]\nsh: badcmd: not found') && bad.text.includes('[退出码 127]'));
const slow = formatResult({ code: -1, stdout: '', stderr: '', timedOut: true });
check('超时结果标为错误并显示超时', slow.isError && slow.text.includes('执行超时'));
check('只有 stderr 也算错误', formatResult({ code: 0, stdout: '', stderr: 'warn' }).isError === true);
check('没有 code 字段也能处理', formatResult({ stdout: 'x' }).text === 'x' && formatResult(null).text === '（命令没有输出）');

check('formatVia：Stellar root 身份', formatVia({ via: 'stellar', uid: 0 }) === 'Stellar · uid 0（root）');
check('formatVia：Stellar / Shizuku 的 shell 身份', formatVia({ via: 'stellar', uid: 2000 }) === 'Stellar · uid 2000（shell）' && formatVia({ via: 'shizuku', uid: 2000 }) === 'Shizuku · uid 2000（shell）');
check('formatVia：Shizuku 其他 uid', formatVia({ via: 'shizuku', uid: 10123 }) === 'Shizuku · uid 10123');
check('formatVia：Root 带 uid / 不带 uid', formatVia({ via: 'root', uid: 0 }) === 'Root · uid 0' && formatVia({ via: 'root', uid: -1 }) === 'Root');
check('formatVia：没有 via 或未知 via 返回空串', formatVia({ code: 0 }) === '' && formatVia({ via: 'other', uid: 0 }) === '' && formatVia(null) === '');

check('getBridge 在普通网页返回 null', getBridge(window) === null);
const fakeBridge = { status: async () => ({}) };
check('getBridge 识别 Capacitor 插件', getBridge({ Capacitor: { Plugins: { ShizukuBridge: fakeBridge } } }) === fakeBridge);
check('getBridge 兼容 window.LanpibenShizuku', getBridge({ LanpibenShizuku: fakeBridge }) === fakeBridge);
check('getBridge 忽略没有 status 方法的对象', getBridge({ Capacitor: { Plugins: { ShizukuBridge: {} } } }) === null);

const read1 = await readFileText(new window.File(['echo hi\n'], 'a.sh', { type: 'text/x-shellscript' })).catch((e) => `ERR:${e.message}`);
check('readFileText 读取 File 内容', read1 === 'echo hi\n');
const read2 = await readFileText({ name: 'b.sh', text: async () => 'echo 2' });
check('readFileText 优先用 File.text()', read2 === 'echo 2');
const read3 = await readFileText(null).then(() => 'resolved', (e) => e.message);
check('readFileText 没有文件时 reject', read3.includes('没有选择文件'));

/* ---------- 普通网页（没有原生桥接） ---------- */
console.log('网页环境（无桥接）');
initShell();
await waitFor('检测完成', () => $('#shellBadge').dataset.state === 'web');
check('常用命令渲染出全部按钮（含“当前身份”）', $$('#shellPresets [data-cmd]').length === SHELL_PRESETS.length && SHELL_PRESETS.length === 5
  && SHELL_PRESETS.some((p) => p.command === 'id' && p.label === '当前身份'));
check('执行方式渲染出 4 个按钮，默认选中“自动”', $$('#shellModes [data-mode]').length === SHELL_MODES.length && SHELL_MODES.length === 4
  && $('#shellModes [data-mode="auto"]').getAttribute('aria-pressed') === 'true'
  && $$('#shellModes [data-mode][aria-pressed="true"]').length === 1);
check('状态显示“网页不可用”并说明原因', $('#shellBadge').textContent === '网页不可用' && $('#shellStatus').textContent.includes('原生桥接'));
check('没有桥接时不能输入/执行/选脚本，也不显示申请授权', $('#shellInput').disabled && $('#shellRun').disabled && $('#shellScriptPick').disabled && $('#shellAuth').hidden);
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await sleep(40);
check('网页里提交命令不会伪造输出', $('#shellOutput').hidden);
$$('#shellPresets [data-cmd]')[0].click();
await sleep(40);
check('网页里点常用命令只填入输入框、不执行', $('#shellInput').value === 'getprop ro.product.model' && $('#shellOutput').hidden);
$('#shellModes [data-mode="root"]').click();
await sleep(20);
check('网页里切换执行方式只改变选中状态，仍不能执行', $('#shellModes [data-mode="root"]').getAttribute('aria-pressed') === 'true'
  && $('#shellModes [data-mode="auto"]').getAttribute('aria-pressed') === 'false' && $('#shellRun').disabled && $('#shellInput').disabled);
$('#shellModes [data-mode="auto"]').click();
await sleep(20);

/* ---------- 有桥接：模拟新插件（Stellar + Shizuku + Root） ---------- */
console.log('有原生桥接（模拟 Stellar / Shizuku / Root 插件）');
const offP = () => ({ installed: false, alive: false, granted: false, uid: -1 });
const state = {
  stellar: { installed: true, alive: true, granted: false, uid: -1 },
  shizuku: offP(),
  suFound: false,
  rootVerified: false,
};
function buildStatus() {
  const s = state.stellar;
  const z = state.shizuku;
  let provider = '';
  if (s.alive && s.granted) provider = 'stellar';
  else if (z.alive && z.granted) provider = 'shizuku';
  else if (s.alive) provider = 'stellar';
  else if (z.alive) provider = 'shizuku';
  else if (s.installed) provider = 'stellar';
  else if (z.installed) provider = 'shizuku';
  const chosen = provider === 'stellar' ? s : provider === 'shizuku' ? z : null;
  return {
    installed: !!chosen,
    binderAlive: !!(chosen && chosen.alive),
    granted: !!(chosen && chosen.granted),
    provider,
    uid: chosen ? chosen.uid : -1,
    isRoot: !!(chosen && chosen.uid === 0),
    suFound: state.suFound || state.rootVerified,
    rootVerified: state.rootVerified,
    stellar: { installed: s.installed, alive: s.alive, granted: s.granted, uid: s.uid },
    shizuku: { installed: z.installed, alive: z.alive, granted: z.granted, uid: z.uid },
  };
}

const calls = { status: 0, request: 0, run: [] };
let statusImpl = async () => buildStatus();
let requestImpl = async () => {
  if (state.stellar.alive && !state.stellar.granted) {
    state.stellar.granted = true;
    state.stellar.uid = 0;
    return { granted: true, provider: 'stellar' };
  }
  if (state.shizuku.alive && !state.shizuku.granted) {
    state.shizuku.granted = true;
    state.shizuku.uid = 2000;
    return { granted: true, provider: 'shizuku' };
  }
  return { granted: false, provider: '' };
};
let runImpl = async () => ({ code: 0, stdout: 'ok\n', stderr: '', timedOut: false, via: 'stellar', uid: 0 });
window.Capacitor = {
  Plugins: {
    ShizukuBridge: {
      status: async () => { calls.status++; return statusImpl(); },
      requestPermission: async () => { calls.request++; return requestImpl(); },
      run: async (opts) => { calls.run.push(opts); return runImpl(opts); },
    },
  },
};

const presetCount = $$('#shellPresets [data-cmd]').length;

// 1) Stellar 运行但未授权
$('#shellRefresh').click();
await waitFor('变为未授权', () => $('#shellBadge').dataset.state === 'denied');
check('检测到 Stellar 运行但未授权：按钮显示“申请 Stellar 授权”', $('#shellBadge').textContent === '未授权'
  && !$('#shellAuth').hidden && $('#shellAuthLabel').textContent === '申请 Stellar 授权');
check('自动方式未授权且没有 su：输入框、执行、选脚本都禁用', $('#shellRun').disabled && $('#shellInput').disabled && $('#shellScriptPick').disabled);
check('常用命令仍可点（只填入输入框）', $$('#shellPresets [data-cmd]').length === presetCount);

$('#shellModes [data-mode="root"]').click();
await sleep(20);
check('切到 Root 方式：未授权也能输入、执行、选脚本', $('#shellModes [data-mode="root"]').getAttribute('aria-pressed') === 'true'
  && $('#shellModes [data-mode="auto"]').getAttribute('aria-pressed') === 'false'
  && !$('#shellRun').disabled && !$('#shellInput').disabled && !$('#shellScriptPick').disabled);
$('#shellModes [data-mode="stellar"]').click();
await sleep(20);
check('切到 Stellar 方式（未授权）：又不能执行', $('#shellRun').disabled && $('#shellInput').disabled && $('#shellScriptPick').disabled);
$('#shellModes [data-mode="auto"]').click();
await sleep(20);
check('切回自动方式：恢复禁用', $('#shellModes [data-mode="auto"]').getAttribute('aria-pressed') === 'true' && $('#shellRun').disabled);

// 2) 申请 Stellar 授权
$('#shellAuth').click();
await waitFor('变为已授权', () => $('#shellBadge').dataset.state === 'granted');
check('申请授权调用了插件并刷新状态', calls.request === 1 && $('#shellAuth').hidden);
check('已授权后输入框、执行、选脚本可用', !$('#shellInput').disabled && !$('#shellRun').disabled && !$('#shellScriptPick').disabled);
check('状态显示 Stellar 和 root 身份', $('#shellStatus').textContent.includes('Stellar') && $('#shellStatus').textContent.includes('uid 0（root）'));
check('Stellar 授权成功后有提示', $$('.toast').some((el) => el.textContent.includes('已获得 Stellar 授权')));

// 3) 自动方式执行命令
$('#shellInput').value = 'id';
runImpl = async () => ({ code: 0, stdout: 'uid=0(root) gid=0(root)\n', stderr: '', timedOut: false, via: 'stellar', uid: 0 });
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('输出出现', () => !$('#shellOutput').hidden && $('#shellOutput').textContent.includes('uid=0(root)'));
check('自动方式执行命令：只传 command，不指定 mode', calls.run.length === 1 && calls.run[0].command === 'id' && calls.run[0].mode === undefined && calls.run[0].script === undefined);
check('输出包含命令、执行方式和结果，不标红', $('#shellOutput').textContent === '$ id\n〔Stellar · uid 0（root）〕\nuid=0(root) gid=0(root)' && !$('#shellOutput').classList.contains('is-error'));
check('执行完按钮恢复可用', !$('#shellRun').disabled && !$('#shellInput').disabled && !$('#shellScriptPick').disabled);

// 4) 点常用命令：填入并自动执行
$$('#shellPresets [data-cmd]')[4].click();
await waitFor('常用命令执行', () => calls.run.length === 2);
check('点“当前身份”会填入 id 并执行', $('#shellInput').value === 'id' && calls.run[1].command === 'id');
await waitFor('第二条输出显示', () => $('#shellOutput').textContent.includes('uid=0(root)'));

// 5) 指定的方式不可用时不能执行
$('#shellModes [data-mode="shizuku"]').click();
await sleep(20);
check('切到 Shizuku 方式（没运行 Shizuku）：输入框和执行禁用', $('#shellRun').disabled && $('#shellInput').disabled && $('#shellScriptPick').disabled);
$('#shellModes [data-mode="auto"]').click();
await sleep(20);

// 6) 空命令
$('#shellInput').value = '   ';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('空命令提示', () => $('#shellOutput').textContent === '先输入要执行的命令');
check('空命令不调用插件并显示错误', calls.run.length === 2 && $('#shellOutput').classList.contains('is-error'));

// 7) 非零退出码 + stderr
runImpl = async () => ({ code: 127, stdout: '', stderr: 'sh: badcmd: not found', timedOut: false, via: 'stellar', uid: 0 });
$('#shellInput').value = 'badcmd';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('错误输出', () => $('#shellOutput').textContent.includes('[退出码 127]'));
check('stderr 和退出码显示为错误样式', $('#shellOutput').textContent.includes('〔Stellar · uid 0（root）〕') && $('#shellOutput').textContent.includes('[stderr]\nsh: badcmd: not found') && $('#shellOutput').classList.contains('is-error'));

// 8) 超时
runImpl = async () => ({ code: -1, stdout: '部分输出', stderr: '', timedOut: true, via: 'stellar', uid: 0 });
$('#shellInput').value = 'sleep 99';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('超时输出', () => $('#shellOutput').textContent.includes('执行超时'));
check('超时结果显示部分输出和超时提示', $('#shellOutput').textContent.includes('部分输出') && $('#shellOutput').classList.contains('is-error'));

// 9) Root 方式执行命令（即使 auto 会选 Stellar，选 Root 时也要显式传 mode）
$('#shellModes [data-mode="root"]').click();
await sleep(20);
runImpl = async (opts) => ({ code: 0, stdout: 'uid=0(root)\n', stderr: '', timedOut: false, via: opts.mode === 'root' ? 'root' : 'stellar', uid: 0 });
$('#shellInput').value = 'id -u';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('Root 命令输出', () => $('#shellOutput').textContent.includes('〔Root · uid 0〕'));
const rootCmdCall = calls.run[calls.run.length - 1];
check('Root 方式执行时把 mode=root 传给插件', calls.run.length === 5 && rootCmdCall.mode === 'root' && rootCmdCall.command === 'id -u');
check('Root 方式输出注明 Root · uid 0', $('#shellOutput').textContent === '$ id -u\n〔Root · uid 0〕\nuid=0(root)' && !$('#shellOutput').classList.contains('is-error'));

// 10) Root 首次弹窗超时
runImpl = async () => ({ code: -1, stdout: '', stderr: '等待 su 授权超时：如果是第一次使用 Root，请在手机的 su 弹窗里点“允许”后重试', timedOut: true, via: 'root', uid: -1 });
$('#shellInput').value = 'id';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('Root 超时输出', () => $('#shellOutput').textContent.includes('等待 su 授权超时'));
check('Root 首次超时显示 su 弹窗提示并标红', $('#shellOutput').classList.contains('is-error') && $('#shellOutput').textContent.includes('〔Root〕'));

// 11) busy 期间全部禁用，且不能切换执行方式
let releaseRun;
runImpl = () => new Promise((resolve) => { releaseRun = () => resolve({ code: 0, stdout: 'done\n', stderr: '', timedOut: false, via: 'root', uid: 0 }); });
const runCountBefore = calls.run.length;
$('#shellInput').value = 'sleep 1; echo done';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('进入执行中状态', () => $('#shellOutput').textContent.includes('执行中') && calls.run.length === runCountBefore + 1);
check('执行中：输入框、执行、刷新、选脚本和执行方式按钮全部禁用', $('#shellInput').disabled && $('#shellRun').disabled && $('#shellRefresh').disabled
  && $('#shellScriptPick').disabled && $$('#shellModes [data-mode]').every((b) => b.disabled));
$('#shellModes [data-mode="auto"]').click();
await sleep(20);
check('执行中点击其他执行方式无效', $('#shellModes [data-mode="root"]').getAttribute('aria-pressed') === 'true' && $('#shellModes [data-mode="auto"]').getAttribute('aria-pressed') === 'false');
$$('#shellPresets [data-cmd]')[0].click();
await sleep(20);
check('执行中点击常用命令不改写输入框', $('#shellInput').value === 'sleep 1; echo done' && calls.run.length === runCountBefore + 1);
check('执行中显示“执行中…”', $('#shellOutput').textContent.startsWith('$ sleep 1; echo done\n执行中…'));
releaseRun();
await waitFor('执行完成', () => $('#shellOutput').textContent.includes('done') && !$('#shellRun').disabled);
check('执行完成后恢复可用，显示 Root 标识', $('#shellOutput').textContent === '$ sleep 1; echo done\n〔Root · uid 0〕\ndone' && !$('#shellInput').disabled && !$('#shellScriptPick').disabled);

// 12) 选择并运行 .sh 脚本（当前是 Root 方式 → 传 mode=root + script + name）
$('#shellModes [data-mode="auto"]').click();
await sleep(20);
let pickClicked = 0;
const scriptInput = $('#shellScriptFile');
const realClick = scriptInput.click.bind(scriptInput);
scriptInput.click = () => { pickClicked++; };
$('#shellScriptPick').click();
check('点“选择 .sh 脚本并运行”会触发隐藏的文件选择框', pickClicked === 1 && scriptInput.getAttribute('type') === 'file'
  && scriptInput.getAttribute('accept').includes('.sh'));
const setFile = (file) => {
  Object.defineProperty(scriptInput, 'files', { value: file ? [file] : [], configurable: true });
  scriptInput.dispatchEvent(new window.Event('change', { bubbles: true }));
};
scriptInput.click = realClick;

const goodScript = '#!/system/bin/sh\necho 你好\r\necho done\r\n';
runImpl = async (opts) => ({ code: 0, stdout: `脚本输出 ${opts.name}\n`, stderr: '', timedOut: false, via: 'stellar', uid: 0 });
const runCountBeforeScript = calls.run.length;
setFile({ name: 'hello.sh', text: async () => goodScript });
await waitFor('脚本输出', () => $('#shellOutput').textContent.includes('脚本输出 hello.sh'));
const scriptCall = calls.run[runCountBeforeScript];
check('选脚本后调用插件：传 script / name，不传 command，自动方式不指定 mode',
  calls.run.length === runCountBeforeScript + 1 && scriptCall.name === 'hello.sh' && scriptCall.command === undefined && scriptCall.mode === undefined);
check('脚本换行被统一成 LF 后原样交给插件', scriptCall.script === '#!/system/bin/sh\necho 你好\necho done\n');
check('脚本输出显示 $ sh <文件名>、执行方式和结果', $('#shellOutput').textContent === '$ sh hello.sh\n〔Stellar · uid 0（root）〕\n脚本输出 hello.sh' && !$('#shellOutput').classList.contains('is-error'));
check('选完脚本后清空文件选择框（可以再选同一个文件）', scriptInput.value === '');
check('脚本运行后提示文字恢复默认', $('#shellScriptHint').textContent.includes('sh') && !$('#shellScriptHint').classList.contains('is-error'));

// 13) 脚本指定执行方式
$('#shellModes [data-mode="root"]').click();
await sleep(20);
runImpl = async (opts) => ({ code: 0, stdout: 'root 脚本\n', stderr: '', timedOut: false, via: opts.mode === 'root' ? 'root' : 'stellar', uid: 0 });
setFile({ name: 'r.sh', text: async () => 'id -u\n' });
await waitFor('Root 脚本输出', () => $('#shellOutput').textContent.includes('root 脚本'));
check('Root 方式运行脚本时传 mode=root', calls.run[calls.run.length - 1].mode === 'root' && calls.run[calls.run.length - 1].name === 'r.sh');
check('Root 方式脚本输出注明 Root', $('#shellOutput').textContent.startsWith('$ sh r.sh\n〔Root · uid 0〕\n'));

// 14) 脚本太大 / 空 / 读取失败：都不调用插件
const runCountBeforeBad = calls.run.length;
setFile({ name: 'big.sh', text: async () => 'a'.repeat(SHELL_SCRIPT_MAX + 10) });
await waitFor('脚本太大提示', () => $('#shellOutput').textContent.includes('脚本太大'));
check('超过 64 KB 的脚本不执行并提示', calls.run.length === runCountBeforeBad && $('#shellOutput').classList.contains('is-error') && $('#shellOutput').textContent.includes('64 KB'));
check('脚本太大的错误也显示在脚本提示里', $('#shellScriptHint').classList.contains('is-error') && $('#shellScriptHint').textContent.includes('脚本太大'));

setFile({ name: 'empty.sh', text: async () => '  \n\n' });
await waitFor('空脚本提示', () => $('#shellOutput').textContent === '脚本是空的');
check('空脚本不执行并提示', calls.run.length === runCountBeforeBad && $('#shellOutput').classList.contains('is-error') && $('#shellScriptHint').textContent === '脚本是空的');

setFile({ name: 'broken.sh', text: async () => { throw new Error('读取失败'); } });
mute();
await waitFor('读取失败提示', () => $('#shellOutput').textContent.includes('读取脚本失败'));
unmute();
check('读取脚本失败时提示且不执行', calls.run.length === runCountBeforeBad && $('#shellOutput').textContent.includes('读取脚本失败：读取失败') && $('#shellOutput').classList.contains('is-error'));
check('脚本失败后按钮仍可用', !$('#shellScriptPick').disabled && !$('#shellRun').disabled);

// 15) 插件抛错（例如没有 su）
runImpl = async () => { throw new Error('没有找到可用的 su（设备可能未 root，或没装 Magisk / KernelSU / APatch）'); };
$('#shellInput').value = 'id';
mute();
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('执行失败输出', () => $('#shellOutput').textContent.includes('执行失败：没有找到可用的 su'));
unmute();
check('插件抛错时显示失败原因并恢复按钮', $('#shellOutput').classList.contains('is-error') && $('#shellOutput').textContent.startsWith('$ id\n〔Root〕') === false
  && $('#shellOutput').textContent.startsWith('$ id\n执行失败：') && !$('#shellRun').disabled && !$('#shellScriptPick').disabled);

// 16) 模拟插件在后面一段：用旧版形状（只有 Shizuku 字段）
console.log('旧版插件形状（只有 Shizuku）');
const legacyState = { installed: true, binderAlive: true, granted: false };
statusImpl = async () => ({ ...legacyState });
requestImpl = async () => { legacyState.granted = true; return { granted: true }; };
runImpl = async (opts) => ({ code: 0, stdout: `旧插件输出：${opts.command}\n`, stderr: '', timedOut: false });
$('#shellModes [data-mode="auto"]').click();
await sleep(20);
$('#shellRefresh').click();
await waitFor('旧形状变为未授权', () => $('#shellBadge').dataset.state === 'denied');
check('旧版形状：按钮显示“申请 Shizuku 授权”', $('#shellAuthLabel').textContent === '申请 Shizuku 授权' && !$('#shellAuth').hidden);
$('#shellAuth').click();
await waitFor('旧形状变为已授权', () => $('#shellBadge').dataset.state === 'granted');
check('旧版形状：授权后提示“已获得 Shizuku 授权”', $$('.toast').some((el) => el.textContent.includes('已获得 Shizuku 授权')));
const beforeLegacy = calls.run.length;
$('#shellInput').value = 'echo hi';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('旧插件输出', () => $('#shellOutput').textContent.includes('旧插件输出：echo hi'));
check('旧插件不返回 via 时输出不显示执行方式标签', $('#shellOutput').textContent === '$ echo hi\n旧插件输出：echo hi' && calls.run.length === beforeLegacy + 1);

// 17) 申请授权抛错
statusImpl = async () => ({ ...legacyState, granted: false });
requestImpl = async () => { throw new Error('无法申请 Shizuku 授权：boom'); };
$('#shellRefresh').click();
await waitFor('再次未授权', () => $('#shellBadge').dataset.state === 'denied');
mute();
$('#shellAuth').click();
await waitFor('授权失败提示', () => $$('.toast').some((el) => el.textContent.includes('申请授权失败')));
unmute();
check('申请授权失败时只提示重试，不崩溃', $('#shellBadge').dataset.state === 'denied' && !$('#shellAuth').hidden && !$('#shellAuth').disabled);

// 18) 仅有 Root（suFound）
statusImpl = async () => ({ provider: '', suFound: true, rootVerified: false, stellar: offP(), shizuku: offP() });
runImpl = async (opts) => ({ code: 0, stdout: 'root-only ok\n', stderr: '', timedOut: false, via: 'root', uid: 0 });
$('#shellRefresh').click();
await waitFor('变为仅有 Root', () => $('#shellBadge').dataset.state === 'root_only');
check('仅有 Root：徽标显示“仅有 Root”，自动方式可用，没有申请授权按钮',
  $('#shellBadge').textContent === '仅有 Root' && !$('#shellInput').disabled && !$('#shellRun').disabled && !$('#shellScriptPick').disabled && $('#shellAuth').hidden);
$('#shellInput').value = 'id';
$('#shellForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await waitFor('仅有 Root 输出', () => $('#shellOutput').textContent.includes('root-only ok'));
check('仅有 Root 时自动方式执行：不传 mode，输出显示 Root', calls.run[calls.run.length - 1].command === 'id' && calls.run[calls.run.length - 1].mode === undefined
  && $('#shellOutput').textContent === '$ id\n〔Root · uid 0〕\nroot-only ok');

// 19) 什么都不装
statusImpl = async () => ({ provider: '', suFound: false, rootVerified: false, stellar: offP(), shizuku: offP() });
$('#shellRefresh').click();
await waitFor('变为未安装', () => $('#shellBadge').dataset.state === 'not_installed');
check('什么都没装：提示安装 Stellar / Shizuku，自动方式禁用，切到 Root 可尝试',
  $('#shellBadge').textContent === '未安装 Stellar / Shizuku' && $('#shellStatus').textContent.includes('su') && $('#shellRun').disabled && $('#shellInput').disabled);
$('#shellModes [data-mode="root"]').click();
await sleep(20);
check('什么都没装时切到 Root 方式仍可输入和执行（交给插件给出找不到 su 的错误）', !$('#shellRun').disabled && !$('#shellInput').disabled && !$('#shellScriptPick').disabled);
$('#shellModes [data-mode="auto"]').click();
await sleep(20);

// 20) 未运行
statusImpl = async () => ({ provider: 'stellar', suFound: false, rootVerified: false, stellar: { installed: true, alive: false, granted: false, uid: -1 }, shizuku: offP() });
$('#shellRefresh').click();
await waitFor('变为未运行', () => $('#shellBadge').dataset.state === 'not_running');
check('服务未运行：提示去启动 Stellar，自动方式禁用，没有申请授权按钮', $('#shellBadge').textContent === '服务未运行' && $('#shellStatus').textContent.includes('Stellar')
  && $('#shellRun').disabled && $('#shellAuth').hidden);
$('#shellModes [data-mode="stellar"]').click();
await sleep(20);
check('Stellar 未运行时指定 Stellar 方式也不能执行', $('#shellRun').disabled && $('#shellInput').disabled);
$('#shellModes [data-mode="auto"]').click();
await sleep(20);

// 21) 状态检测抛错
statusImpl = async () => { throw new Error('binder 已断开'); };
mute();
$('#shellRefresh').click();
await waitFor('检测失败状态', () => $('#shellBadge').dataset.state === 'error');
unmute();
check('状态检测失败时显示原因并禁用执行', $('#shellBadge').textContent === '检测失败' && $('#shellStatus').textContent.includes('binder 已断开')
  && $('#shellRun').disabled && $('#shellInput').disabled && $('#shellScriptPick').disabled && $('#shellAuth').hidden);

// 22) 恢复
state.stellar = { installed: true, alive: true, granted: true, uid: 0 };
state.shizuku = offP();
state.suFound = false;
statusImpl = async () => buildStatus();
$('#shellRefresh').click();
await waitFor('恢复已授权', () => $('#shellBadge').dataset.state === 'granted');
check('重新检测能恢复到已授权', !$('#shellRun').disabled && !$('#shellInput').disabled);

check('页面结构完整（分区/面板/图标/控件）',
  !!$('#tab-shell') && !!$('#panel-shell') && !!window.document.querySelector('#i-terminal')
  && $('#panel-shell').getAttribute('aria-labelledby') === 'tab-shell'
  && !!$('#shellModes') && !!$('#shellScriptPick') && !!$('#shellScriptFile') && !!$('#shellScriptHint') && !!$('#shellAuthLabel'));

// 23) APK 里首次打开：status() 还没返回时显示“检测中…”，不闪“网页不可用”
{
  const dom2 = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
  dom2.window.Capacitor = { Plugins: { ShizukuBridge: { status: () => new Promise(() => {}) } } };
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = dom2.window;
  globalThis.document = dom2.window.document;
  initShell();
  const d2 = dom2.window.document;
  check('有桥接但状态未返回时显示“检测中…”且不能执行',
    d2.querySelector('#shellBadge').textContent === '检测中…'
    && d2.querySelector('#shellBadge').dataset.state === 'checking'
    && d2.querySelector('#shellStatus').textContent.includes('正在检查')
    && d2.querySelector('#shellRun').disabled && d2.querySelector('#shellInput').disabled
    && d2.querySelector('#shellScriptPick').disabled && d2.querySelector('#shellAuth').hidden);
  globalThis.window = prevWindow;
  globalThis.document = prevDocument;
}

check('测试过程没有脚本报错', problems.length === 0);
if (problems.length) realConsoleError(problems);

realConsoleError(failed ? `\nStellar / Shizuku / Root 命令分区测试失败：${failed} 项` : '\nStellar / Shizuku / Root 命令分区测试全部通过');
process.exit(failed ? 1 : 0);
