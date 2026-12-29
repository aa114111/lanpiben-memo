// “KSU 模块”分区测试：root 脚本生成、模块列表/操作结果解析、界面行为（模拟原生桥接）。
// 注意：这里测的是网页端逻辑与脚本文本，真机上 su 授权、模块目录读写和 WebUI 效果无法在云端验证。
// 运行：node scripts/test-ksu.mjs
import {
  readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, rmSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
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

const realConsoleError = console.error.bind(console);
const mute = () => { console.error = () => {}; };
const unmute = () => { console.error = realConsoleError; };

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
vc.on('error', (...args) => problems.push(args.join(' ')));

const ksu = await import(pathToFileURL(join(ROOT, 'js', 'ksu.js')).href);
const {
  KSU_ROOT_DIR, MODULE_ID_RE, MODULE_ACTIONS, isValidModuleId, shQuote, decodeBase64Utf8,
  parseModuleFlags, moduleStatus, canRunModuleTools, moduleSummary, parseModuleList,
  buildListScript, buildModuleActionScript, parseActionOutput, rootFailure, buildListView, initKsu,
  GHOSTLOCK_PACKAGE, GHOSTLOCK_VERSION, ESC_APPS, ESC_WEB_TEXT, ESC_UNSUPPORTED_TEXT,
  ESC_INSTALL_TEXT, ESC_NEED_PERMISSION_TEXT,
  escCapabilities, indexAppStatuses, buildEscAppView, renderEscApp, findEscApp, initEscPanel,
} = ksu;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(label, fn, timeout = 3000) {
  const start = Date.now();
  for (;;) {
    let ok = false;
    try { ok = await fn(); } catch (_) { ok = false; }
    if (ok) return;
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`);
    await sleep(15);
  }
}

/* ---------- 测试数据工具 ---------- */
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const BEGIN = '__LBP_KSU_BEGIN__';
const END = '__LBP_KSU_END__';
const NODIR = '__LBP_KSU_NODIR__';

function moduleLine(m) {
  return [
    b64(m.id), b64(m.name ?? ''), b64(m.version ?? ''), b64(m.versionCode ?? ''),
    b64(m.author ?? ''), b64(m.description ?? ''), b64(m.updateJson ?? ''), m.flags ?? '',
  ].join('|');
}
function listStdout(mods, { prefix = '', suffix = '' } = {}) {
  return `${prefix}${BEGIN}\n${mods.map(moduleLine).join('\n')}\n${END}\n${suffix}`;
}

const SAMPLE = [
  { id: 'update_mod', name: 'Update Mod', version: '2.0', versionCode: '20', author: 'Dev', description: '等待更新', flags: 'UW' },
  { id: 'remove_mod', name: 'Remove Me', version: '1.0', versionCode: '1', author: 'Dev', description: '待删除', flags: 'RA' },
  { id: 'ksu_sample', name: '示例模块 <b>粗</b>', version: '1.2.3', versionCode: '12', author: '张三', description: '第一行\n第二行 <img src=x onerror=alert(1)>', updateJson: 'https://example.com/u.json', flags: 'WAS' },
  { id: 'disabled_mod', name: 'Disabled Mod', version: '0.9', versionCode: '9', author: '李四', description: '', flags: 'DWM' },
];
const SAMPLE_OUT = listStdout(SAMPLE);

/* ============================================================
 * 一、纯函数
 * ============================================================ */
console.log('常量与模块 ID 校验');
check('模块目录是 /data/adb/modules', KSU_ROOT_DIR === '/data/adb/modules');
check('支持的操作正好是 disable/enable/remove/unremove/action',
  Array.isArray(MODULE_ACTIONS) && MODULE_ACTIONS.join(',') === 'disable,enable,remove,unremove,action');
for (const id of ['a', 'A', '0_mod', 'ksu_sample', 'module.v1-beta_2', 'a'.repeat(128), '_x']) {
  check(`合法 ID：${id.length > 20 ? `a×${id.length}` : id}`, isValidModuleId(id) && MODULE_ID_RE.test(id));
}
for (const bad of ['', '.hidden', '-x', 'a b', 'a/b', '../etc', '..', 'a;rm -rf /', 'a$b', 'a`b`', "a'b", 'a"b', '模块', 'a\nb', 'a'.repeat(129), null, undefined, 123, {}, ['a']]) {
  check(`拒绝非法 ID：${JSON.stringify(bad)?.slice(0, 24)}`, !isValidModuleId(bad));
}

console.log('shQuote 与 base64 解码');
check('shQuote 普通值', shQuote('abc') === "'abc'");
check('shQuote 单引号转义', shQuote("a'b") === "'a'\\''b'");
check('shQuote 多个单引号', shQuote("'a''b'") === "''\\''a'\\'''\\''b'\\'''");
{
  // 交给真正的 sh 验证：printf '%s' <shQuote(值)> 还原出来的必须和原值逐字节一致
  const samples = ['', 'abc', "a'b", "'a''b'", "it's a 'test'", '$(id) `id` $HOME', 'a\nb\tc', '"quoted"', '\\backslash\\', '中文 模块 🚀', 'a; rm -rf /', '* ? [a]'];
  const bad = samples.filter((s) => execFileSync('sh', ['-c', `printf '%s' ${shQuote(s)}`], { encoding: 'utf8' }) !== s);
  check('shQuote 生成的单引号串交给真实 sh 解析后与原文一致（$、反引号、引号、换行、通配符都不会被展开）', bad.length === 0);
}
check('shQuote 空值与 null 都变成空单引号', shQuote('') === "''" && shQuote(null) === "''" && shQuote(undefined) === "''");
check('shQuote 包住 $() 与反引号（不会被 shell 展开）', shQuote('$(id)`id`') === "'$(id)`id`'");
check('shQuote 内部换行保持原样', shQuote('a\nb') === "'a\nb'");
check('base64 解码中文', decodeBase64Utf8(b64('示例模块 · 中文')) === '示例模块 · 中文');
check('base64 解码 emoji 与换行', decodeBase64Utf8(b64('🚀\n第二行')) === '🚀\n第二行');
check('base64 空值返回空字符串', decodeBase64Utf8('') === '' && decodeBase64Utf8(null) === '' && decodeBase64Utf8(undefined) === '');
check('base64 坏数据返回空字符串而不是抛错', decodeBase64Utf8('!!!not-base64!!!') === '' && decodeBase64Utf8('a') === '');

console.log('标志位 / 状态 / 能力');
const none = parseModuleFlags('');
check('空 flags 全部为 false', Object.values(none).every((v) => v === false));
const all = parseModuleFlags('DRUMAWSPX');
check('全部标志字母都能识别', all.disabled && all.remove && all.update && all.skipMount && all.hasAction
  && all.hasWebUi && all.hasService && all.hasPostFsData && all.hasUninstall);
check('M 对应 skipMount，X 对应 hasUninstall，S/P 对应 service/post-fs-data',
  parseModuleFlags('M').skipMount === true && parseModuleFlags('M').hasService === false
  && parseModuleFlags('X').hasUninstall === true && parseModuleFlags('X').hasWebUi === false
  && parseModuleFlags('S').hasService === true && parseModuleFlags('S').hasPostFsData === false
  && parseModuleFlags('P').hasPostFsData === true && parseModuleFlags('P').hasService === false);
check('flags 为 null 时不抛错', Object.values(parseModuleFlags(null)).every((v) => v === false));

check('状态优先级：待删除 > 已禁用 > 已启用',
  moduleStatus({ remove: true, disabled: true }).key === 'remove' && moduleStatus({ remove: true }).label === '待删除'
  && moduleStatus({ disabled: true }).key === 'disabled' && moduleStatus({ disabled: true }).label === '已禁用'
  && moduleStatus({}).key === 'active' && moduleStatus({}).label === '已启用');
check('状态对 null 也不抛错', moduleStatus(null).key === 'active');

check('启用且无待更新标志时可以运行 action.sh / WebUI', canRunModuleTools({}) === true && canRunModuleTools({ skipMount: true, hasWebUi: true }) === true);
check('已禁用 / 待删除 / 待更新 / 空值不能运行工具',
  !canRunModuleTools({ disabled: true }) && !canRunModuleTools({ remove: true })
  && !canRunModuleTools({ update: true }) && !canRunModuleTools(null) && !canRunModuleTools(undefined));

const sum = moduleSummary([
  { disabled: false, remove: false, update: false }, { disabled: true, remove: false, update: true },
  { disabled: true, remove: true, update: false }, { disabled: false, remove: false, update: true },
]);
check('moduleSummary 统计启用/禁用/待删除/待更新', sum.total === 4 && sum.enabled === 2 && sum.disabled === 1 && sum.remove === 1 && sum.update === 2);
check('待删除的模块不重复计入禁用数', moduleSummary([{ disabled: true, remove: true }]).disabled === 0);
check('moduleSummary 对空值返回全 0', JSON.stringify(moduleSummary(null)) === JSON.stringify({ total: 0, enabled: 0, disabled: 0, remove: 0, update: 0 }));

console.log('parseModuleList：正常列表');
const parsed = parseModuleList(SAMPLE_OUT);
check('解析成功且不是无目录', parsed.ok && !parsed.noDir && parsed.error === '');
check('读出 4 个模块', parsed.modules.length === 4);
check('排序：启用在前（按名称忽略大小写）、禁用其次、待删除最后',
  parsed.modules.map((m) => m.id).join(',') === 'update_mod,ksu_sample,disabled_mod,remove_mod');
const sample = parsed.modules.find((m) => m.id === 'ksu_sample');
check('字段完整解码（名称/版本/versionCode/作者/描述）',
  sample.name === '示例模块 <b>粗</b>' && sample.version === '1.2.3' && sample.versionCode === '12'
  && sample.author === '张三' && sample.description === '第一行\n第二行 <img src=x onerror=alert(1)>');
check('updateJson 只暴露 hasUpdateJson 布尔值', sample.hasUpdateJson === true && !('updateJson' in sample));
check('flags 展开到对象', sample.hasWebUi && sample.hasAction && sample.hasService && !sample.disabled && !sample.remove && !sample.update);
const upd = parsed.modules.find((m) => m.id === 'update_mod');
check('待更新模块：update=true 且仍算启用状态', upd.update === true && moduleStatus(upd).key === 'active' && !canRunModuleTools(upd));
const rem = parsed.modules.find((m) => m.id === 'remove_mod');
check('待删除模块：remove=true、hasAction=true、状态为待删除', rem.remove === true && rem.hasAction === true && moduleStatus(rem).key === 'remove');
const dis = parsed.modules.find((m) => m.id === 'disabled_mod');
check('禁用模块：disabled、WebUI、skipMount 标志正确', dis.disabled && dis.hasWebUi && dis.skipMount && !dis.hasAction && dis.description === '');

console.log('parseModuleList：特殊内容与异常输入');
const tricky = parseModuleList(listStdout([
  { id: 'pipe_mod', name: 'A|B|C', version: '1|2', author: 'x|y', description: '带|竖线和\n换行', flags: 'W' },
  { id: 'nodesc', name: '', version: '', versionCode: '', author: '', description: '', flags: '' },
]));
check('模块内容里的 | 和换行不会串列', tricky.modules.length === 2
  && tricky.modules.find((m) => m.id === 'pipe_mod').name === 'A|B|C'
  && tricky.modules.find((m) => m.id === 'pipe_mod').description === '带|竖线和\n换行'
  && tricky.modules.find((m) => m.id === 'pipe_mod').hasWebUi === true);
check('名称为空时用模块 ID 兜底', tricky.modules.find((m) => m.id === 'nodesc').name === 'nodesc');

const longText = parseModuleList(listStdout([
  { id: 'long', name: 'N'.repeat(260), version: 'V'.repeat(200), versionCode: 'C'.repeat(80), author: 'A'.repeat(200), description: 'D'.repeat(1500), flags: '' },
])).modules[0];
check('过长字段会截断并带省略号（名称 200 / 版本 120 / versionCode 40 / 作者 160 / 描述 1200）',
  longText.name.length === 201 && longText.name.endsWith('…') && longText.version.length === 121 && longText.version.endsWith('…')
  && longText.versionCode.length === 41 && longText.versionCode.endsWith('…') && longText.author.length === 161 && longText.author.endsWith('…')
  && longText.description.length === 1201 && longText.description.endsWith('…'));

const noisy = parseModuleList(listStdout(SAMPLE, {
  prefix: 'WARNING: linker: something\n__LBP_KSU_BEGIN__\n', suffix: 'su: extra line after end\n',
}));
check('忽略标记之外的杂音（脚本标记外多出来的行）', noisy.ok && noisy.modules.length === 4);

const crlf = parseModuleList(SAMPLE_OUT.replace(/\n/g, '\r\n'));
check('CRLF 换行也能解析', crlf.ok && crlf.modules.length === 4);

const dirty = parseModuleList([
  BEGIN,
  moduleLine({ id: 'good_one', name: 'Good', flags: 'W' }),
  '',
  '   ',
  'only|seven|columns|here|are|present',
  `${moduleLine({ id: 'too_many', name: 'TooMany', flags: '' })}|extra`,
  moduleLine({ id: '../evil', name: '坏 ID', flags: '' }),
  moduleLine({ id: 'good_one', name: '重复的', flags: 'D' }),
  moduleLine({ id: 'bad_flag_line', name: 'BadBase64'.slice(0, 0), flags: '' }).replace(b64('bad_flag_line'), '!!!'),
  moduleLine({ id: 'also_good', name: 'Also', flags: 'R' }),
  END,
].join('\n'));
check('坏行被跳过（列数不对、非法 ID、重复 ID、坏 base64）',
  dirty.ok && dirty.modules.map((m) => m.id).join(',') === 'good_one,also_good');
check('重复 ID 保留先出现的那一条', dirty.modules[0].name === 'Good' && !dirty.modules[0].disabled);

const noDir = parseModuleList(`some warning\n${NODIR}\n`);
check('无目录标记：ok、noDir、无模块', noDir.ok && noDir.noDir && noDir.modules.length === 0 && noDir.error === '');
const noDirWithGarbage = parseModuleList(`${NODIR}\n${BEGIN}\n${moduleLine({ id: 'x', flags: '' })}\n${END}\n`);
check('同时出现无目录标记和列表时以无目录为准', noDirWithGarbage.ok && noDirWithGarbage.noDir && noDirWithGarbage.modules.length === 0);

const noEnd = parseModuleList(`${BEGIN}\n${moduleLine({ id: 'a', flags: '' })}\n`);
const noBegin = parseModuleList(`${moduleLine({ id: 'a', flags: '' })}\n${END}\n`);
const swapped = parseModuleList(`${END}\n${moduleLine({ id: 'a', flags: '' })}\n${BEGIN}\n`);
const onlyEnd = parseModuleList(`${END}\n`);
const emptyOut = parseModuleList('');
const nullOut = parseModuleList(null);
check('缺少结束标记：失败并给出说明', !noEnd.ok && noEnd.modules.length === 0 && noEnd.error.includes('没有读到完整'));
check('缺少开始标记：失败', !noBegin.ok && !noBegin.noDir && noBegin.error.length > 0);
check('结束标记在开始标记前面：失败', !swapped.ok && swapped.modules.length === 0);
check('只有结束标记 / 空输出 / null：失败', !onlyEnd.ok && !emptyOut.ok && !nullOut.ok && !nullOut.noDir);
check('空列表（有 BEGIN/END 但没模块）解析成功且 0 个模块', parseModuleList(`${BEGIN}\n${END}\n`).ok && parseModuleList(`${BEGIN}\n${END}\n`).modules.length === 0);

/* ---------- 脚本生成 ---------- */
console.log('buildListScript');
const listScript = buildListScript();
check('包含模块目录与三个标记', listScript.includes('KSU_ROOT=/data/adb/modules') && listScript.includes('__LBP_KSU_NODIR__')
  && listScript.includes(BEGIN) && listScript.includes(END));
check('目录不存在时输出无目录标记并退出', /if \[ ! -d "\$KSU_ROOT" \]; then\n\s+printf '__LBP_KSU_NODIR__\\n'\n\s+exit 0\nfi/.test(listScript));
check('跳过非目录和符号链接（防止模块目录被软链到别处）', listScript.includes('[ -d "$d" ] || continue') && listScript.includes('[ -L "$d" ] && continue'));
check('用 base64 输出字段（内容里有 | 或换行也不会串列）', listScript.includes("b64() { printf '%s' \"$1\" | base64 | tr -d '\\n'; }")
  && listScript.includes(`"$(b64 "$id")" "$(b64 "$name")" "$(b64 "$version")" "$(b64 "$versionCode")" "$(b64 "$author")" "$(b64 "$description")" "$(b64 "$updateJson")" "$flags"`));
check('读取 module.prop 的 6 个字段并去掉 \\r', listScript.includes('done < "$d/module.prop"') && listScript.includes('line=${line%"$CR"}')
  && ['name=*)', 'version=*)', 'versionCode=*)', 'author=*)', 'description=*)', 'updateJson=*)'].every((s) => listScript.includes(s)));
check('九个标志位各自对应正确的文件/目录',
  listScript.includes('[ -e "$d/disable" ] && flags="${flags}D"')
  && listScript.includes('[ -e "$d/remove" ] && flags="${flags}R"')
  && listScript.includes('[ -e "$d/update" ] && flags="${flags}U"')
  && listScript.includes('[ -e "$d/skip_mount" ] && flags="${flags}M"')
  && listScript.includes('[ -f "$d/action.sh" ] && flags="${flags}A"')
  && listScript.includes('[ -f "$d/webroot/index.html" ] && flags="${flags}W"')
  && listScript.includes('[ -f "$d/service.sh" ] && flags="${flags}S"')
  && listScript.includes('[ -f "$d/post-fs-data.sh" ] && flags="${flags}P"')
  && listScript.includes('[ -f "$d/uninstall.sh" ] && flags="${flags}X"'));
check('列表脚本只读，不包含删除/写入/执行模块文件的命令', !/\brm\b|\btouch\b|\bmv\b|\bcp\b|\beval\b|\bsh \.\//.test(listScript));
check('列表脚本用 while read 逐行读 module.prop，不会 source 执行它', !/\bsource\b|^\s*\.\s+"?\$d/m.test(listScript));

console.log('buildModuleActionScript');
for (const badId of ['../x', '', 'a b', 'a;b', '.x', null]) {
  let threw = false;
  try { buildModuleActionScript(badId, 'disable'); } catch (_) { threw = true; }
  check(`非法 ID ${JSON.stringify(badId)} 直接抛错（不生成脚本）`, threw);
}
for (const badAction of ['exec', 'install', 'rm', '', null, undefined, 'DISABLE']) {
  let threw = false;
  try { buildModuleActionScript('good_mod', badAction); } catch (_) { threw = true; }
  check(`不支持的操作 ${JSON.stringify(badAction)} 直接抛错`, threw);
}
const sDisable = buildModuleActionScript('my_mod', 'disable');
const sEnable = buildModuleActionScript('my_mod', 'enable');
const sRemove = buildModuleActionScript('my_mod', 'remove');
const sUnremove = buildModuleActionScript('my_mod', 'unremove');
const sAction = buildModuleActionScript('my_mod', 'action');
for (const [name, s] of [['disable', sDisable], ['enable', sEnable], ['remove', sRemove], ['unremove', sUnremove], ['action', sAction]]) {
  check(`${name}：先确认模块目录存在，不存在时输出 ERR 并退出 4`,
    s.includes('KSU_ROOT=/data/adb/modules') && s.includes(`D="$KSU_ROOT/"'my_mod'`)
    && s.includes('if [ ! -d "$D" ]; then') && s.includes('__LBP_KSU_ERR__模块目录不存在，可能已经被删除或已重启清理\\n')
    && /exit 4\n/.test(s));
  check(`${name}：不会直接 rm -rf 模块目录`, !/rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+"?\$D"?(\/)?[\s"']/.test(s.replace(/rm -f "\$D\/(disable|remove)"/g, '')));
}
check('disable：待删除模块拒绝切换并退出 5', sDisable.includes('if [ -e "$D/remove" ]; then') && sDisable.includes('不能再切换启用状态') && /exit 5\n/.test(sDisable));
check('disable：只在末尾 touch disable', sDisable.indexOf('touch "$D/disable"') > sDisable.indexOf('if [ -e "$D/remove" ]') && sDisable.includes('if ! touch "$D/disable"; then'));
check('enable：只 rm -f disable 标记', sEnable.includes('if ! rm -f "$D/disable"; then') && !sEnable.includes('touch '));
check('remove：只 touch remove 标记（标记删除）', sRemove.includes('if ! touch "$D/remove"; then') && !sRemove.includes('rm -rf'));
check('unremove：只 rm -f remove 标记', sUnremove.includes('if ! rm -f "$D/remove"; then') && !sUnremove.includes('touch '));
for (const [name, s] of [['disable', sDisable], ['enable', sEnable], ['remove', sRemove], ['unremove', sUnremove]]) {
  check(`${name}：成功后打印 OK 标记`, s.trim().endsWith("printf '__LBP_KSU_OK__\\n'") && !s.includes('__LBP_KSU_RC__'));
}
check('action：已禁用/待删除/待更新时拒绝并退出 5',
  sAction.includes('if [ -e "$D/disable" ] || [ -e "$D/remove" ] || [ -e "$D/update" ]; then')
  && sAction.includes('模块已禁用或正在等待重启，请重启后再运行 action.sh') && /exit 5\n/.test(sAction));
check('action：没有 action.sh 时退出 4', sAction.includes('if [ ! -f "$D/action.sh" ]; then') && sAction.includes('这个模块没有 action.sh'));
check('action：在模块目录里用 sh ./action.sh 运行，并输出退出码标记后以同样退出码结束',
  sAction.includes('cd "$D" || exit 9') && sAction.includes('sh ./action.sh\nlbp_rc=$?')
  && sAction.includes("printf '\\n__LBP_KSU_RC__%s\\n' \"$lbp_rc\"") && sAction.includes('exit "$lbp_rc"'));
check('action：不打印 OK 标记（避免和 action.sh 自己的输出混淆）', !sAction.includes('__LBP_KSU_OK__'));

console.log('parseActionOutput：标记类操作');
const okRes = parseActionOutput({ stdout: '__LBP_KSU_OK__\n', stderr: '', code: 0, timedOut: false }, 'disable');
check('标记操作成功：ok=true、isError=false、无提示文字', okRes.ok && !okRes.isError && okRes.text === '' && okRes.code === 0);
const errRes = parseActionOutput({ stdout: '日志行\n__LBP_KSU_ERR__无法创建 disable 标记（没有写入权限）\n', stderr: '', code: 6 }, 'disable');
check('标记操作失败：取出 ERR 后的说明并去掉标记', !errRes.ok && errRes.isError && errRes.text === '无法创建 disable 标记（没有写入权限）' && errRes.code === 6);
const toRes = parseActionOutput({ stdout: '', stderr: '', code: 0, timedOut: true }, 'disable');
check('标记操作超时：提示去 su 弹窗点允许', !toRes.ok && toRes.text.includes('等待 Root 授权超时') && toRes.text.includes('允许'));
const toErrRes = parseActionOutput({ stdout: '', stderr: 'su: timeout', code: 0, timedOut: true }, 'enable');
check('标记操作超时且有 stderr 时优先显示 stderr', !toErrRes.ok && toErrRes.text === 'su: timeout');
const noMarker = parseActionOutput({ stdout: '', stderr: '', code: 1 }, 'remove');
check('没有 OK 标记：失败并按退出码提示', !noMarker.ok && noMarker.text.includes('退出码 1') && noMarker.text.includes('模块可能已被删除或没有写入权限'));
const okWithCode = parseActionOutput({ stdout: '__LBP_KSU_OK__\n', stderr: '', code: 1 }, 'remove');
check('有 OK 标记但 shell 退出码非 0：仍算失败', !okWithCode.ok);
const okWithErr = parseActionOutput({ stdout: '__LBP_KSU_OK__\n', stderr: 'warning: x', code: 0 }, 'unremove');
check('有 OK 标记但 stderr 有内容：算失败并显示 stderr', !okWithErr.ok && okWithErr.text === 'warning: x');
const okTimeout = parseActionOutput({ stdout: '__LBP_KSU_OK__\n', stderr: '', code: 0, timedOut: true }, 'unremove');
check('有 OK 标记但超时：算失败', !okTimeout.ok);
const weird = parseActionOutput({ stdout: null, stderr: null, code: 'x' }, 'disable');
check('输出字段缺失/类型异常时不抛错且算失败', !weird.ok && weird.text.includes('-1'));
const errTwice = parseActionOutput({ stdout: '__LBP_KSU_ERR__第一条\n__LBP_KSU_ERR__第二条\n', stderr: '', code: 5 }, 'disable');
check('多个 ERR 标记只取第一条', errTwice.text === '第一条');

console.log('parseActionOutput：action.sh');
const aOk = parseActionOutput({ stdout: 'hello\ndone\n\n__LBP_KSU_RC__0\n', stderr: '', code: 0 }, 'action');
check('action 成功：留下输出、剥掉退出码标记', aOk.ok && !aOk.isError && aOk.code === 0 && aOk.text === 'hello\ndone');
const aFail = parseActionOutput({ stdout: 'boom\n\n__LBP_KSU_RC__7\n', stderr: '', code: 7 }, 'action');
check('action 退出码非 0：失败并保留输出和退出码', !aFail.ok && aFail.isError && aFail.code === 7 && aFail.text === 'boom\n[退出码 7]');
const aRcDiff = parseActionOutput({ stdout: 'x\n__LBP_KSU_RC__3\n', stderr: '', code: 0 }, 'action');
check('action 的退出码以脚本里记录的为准（即使外层 su 返回 0）', !aRcDiff.ok && aRcDiff.code === 3 && aRcDiff.text.includes('[退出码 3]'));
const aNeg = parseActionOutput({ stdout: 'x\n__LBP_KSU_RC__-1\n', stderr: '', code: 1 }, 'action');
check('action 退出码可以是负数（被信号结束）', !aNeg.ok && aNeg.code === -1);
const aErr = parseActionOutput({ stdout: '__LBP_KSU_ERR__模块已禁用或正在等待重启，请重启后再运行 action.sh\n', stderr: '', code: 5 }, 'action');
check('action 被脚本拒绝（ERR 标记）：失败并显示原因和退出码', !aErr.ok && aErr.code === 5 && aErr.text === '模块已禁用或正在等待重启，请重启后再运行 action.sh\n[退出码 5]');
const aTimeout = parseActionOutput({ stdout: 'partial\n', stderr: '', code: 124, timedOut: true }, 'action');
check('action 超时：保留已有输出并标记超时', !aTimeout.ok && aTimeout.text.includes('partial') && aTimeout.text.includes('[执行超时，已结束]') && !aTimeout.text.includes('退出码'));
const aStderr = parseActionOutput({ stdout: 'out\n__LBP_KSU_RC__0\n', stderr: 'warn\n', code: 0 }, 'action');
check('action 有 stderr：显示 [stderr] 并算失败', !aStderr.ok && aStderr.text.includes('out') && aStderr.text.includes('[stderr]\nwarn'));
const aEmpty = parseActionOutput({ stdout: '__LBP_KSU_RC__0\n', stderr: '', code: 0 }, 'action');
check('action 成功但没输出：显示占位文字', aEmpty.ok && aEmpty.text === '（action.sh 没有输出）');
const aSilent = parseActionOutput({ stdout: '', stderr: '', code: 1 }, 'action');
check('action 无输出无标记且失败：至少显示退出码', !aSilent.ok && aSilent.code === 1 && aSilent.text === '[退出码 1]');
const aCrlf = parseActionOutput({ stdout: 'line1\r\nline2\r\n__LBP_KSU_RC__0\r\n', stderr: '', code: 0 }, 'action');
check('action CRLF 输出规整为 LF', aCrlf.ok && aCrlf.text === 'line1\nline2');
const aNoActionArg = parseActionOutput({ stdout: 'x\n__LBP_KSU_RC__2\n', stderr: '', code: 2 });
check('action 是默认操作类型', !aNoActionArg.ok && aNoActionArg.code === 2);
const aErrAndRc = parseActionOutput({ stdout: '__LBP_KSU_ERR__原因\n__LBP_KSU_RC__5\n', stderr: '', code: 5 }, 'action');
check('action 同时有 ERR 和 RC 标记：都取出且不重复显示', !aErrAndRc.ok && aErrAndRc.code === 5 && aErrAndRc.text === '原因\n[退出码 5]');
const aInline = parseActionOutput({ stdout: 'echo __LBP_KSU_RC__9 __LBP_KSU_ERR__x __LBP_KSU_OK__\n__LBP_KSU_RC__0\n', stderr: '', code: 0 }, 'action');
check('action.sh 输出行中间碰巧出现标记字样：不误判为退出码/错误/OK', aInline.ok && aInline.code === 0 && aInline.text === 'echo __LBP_KSU_RC__9 __LBP_KSU_ERR__x __LBP_KSU_OK__');
const aOkInline = parseActionOutput({ stdout: 'xx__LBP_KSU_OK__\n', stderr: '', code: 1 }, 'disable');
check('标记类操作：OK 标记不在行首独占一行时不算成功', !aOkInline.ok);
const okErrInline = parseActionOutput({ stdout: '__LBP_KSU_OK__ trailing\n', stderr: '', code: 0 }, 'disable');
check('标记类操作：OK 标记后面跟了别的文字不算成功', !okErrInline.ok);

console.log('rootFailure');
check('uid 0 且未超时：没有错误', rootFailure({ uid: 0, code: 0 }) === '' && rootFailure({ uid: 0, code: 1, stderr: 'x' }) === '');
check('超时：提示 su 授权超时', rootFailure({ timedOut: true, uid: -1 }).includes('等待 Root 授权超时'));
check('uid 非 0 且没有 stderr：提示确认已 root 并点允许', (() => { const t = rootFailure({ uid: 2000 }); return t.includes('没有拿到 Root 权限') && t.includes('允许'); })());
check('uid 非 0 且有 stderr：带上 stderr 细节', rootFailure({ uid: 2000, stderr: 'Permission denied\n' }) === '没有拿到 Root 权限：Permission denied');
check('uid 缺失或为 null（旧版插件不返回 uid）按失败处理，不能当成 uid 0',
  rootFailure({}).includes('没有拿到 Root 权限') && rootFailure({ uid: null }).includes('没有拿到 Root 权限')
  && rootFailure({ uid: undefined }).includes('没有拿到 Root 权限') && rootFailure(null).includes('没有拿到 Root 权限'));
check('uid 是字符串 "0" 时也算拿到 root', rootFailure({ uid: '0' }) === '' && rootFailure({ uid: 0, timedOut: false }) === '');

console.log('buildListView');
const vNoDir = buildListView({ ok: true, noDir: true, modules: [] });
check('没有模块目录：徽标“未发现 KSU”，说明提到目录和 KernelSU / APatch',
  vNoDir.badge === '未发现 KSU' && vNoDir.badgeState === 'empty' && vNoDir.modules.length === 0
  && vNoDir.status.includes('/data/adb/modules') && vNoDir.status.includes('KernelSU') && vNoDir.status.includes('APatch') && vNoDir.empty === '');
const vZero = buildListView({ ok: true, noDir: false, modules: [] });
check('0 个模块：徽标“0 个模块”、空态文字', vZero.badge === '0 个模块' && vZero.badgeState === 'empty' && vZero.empty === '还没有安装任何模块。' && vZero.status.includes('/data/adb/modules'));
const vList = buildListView(parseModuleList(SAMPLE_OUT));
check('有模块：徽标“4 个模块”，状态汇总启用/禁用/待删除/待更新',
  vList.badge === '4 个模块' && vList.badgeState === 'ready' && vList.empty === '' && vList.modules.length === 4
  && vList.status.includes('共 4 个模块：已启用 2 · 已禁用 1 · 待删除 1 · 待更新 1') && vList.status.includes('重启'));
const vOnly = buildListView({ ok: true, modules: [{ id: 'a', name: 'A', disabled: false, remove: false, update: false }] });
check('只有启用模块时不显示“待删除 / 待更新”', vOnly.status.includes('已启用 1 · 已禁用 0') && !vOnly.status.includes('待删除') && !vOnly.status.includes('待更新'));
check('buildListView 对 null 不抛错', buildListView(null).badge === '0 个模块');

/* ============================================================
 * 二、生成的脚本交给真实 sh 执行（把 KSU_ROOT 换成临时目录）
 * ============================================================ */
console.log('真实 sh：列表脚本与操作脚本');
{
  const tmp = mkdtempSync(join(tmpdir(), 'lbp-ksu-'));
  const modulesDir = join(tmp, 'modules');
  mkdirSync(modulesDir);
  const put = (dir, rel, content = '') => {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  };
  const runSh = (script, input) => {
    try {
      const stdout = execFileSync('sh', ['-s'], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
      return { stdout, stderr: '', code: 0 };
    } catch (e) {
      return { stdout: String(e.stdout || ''), stderr: String(e.stderr || ''), code: typeof e.status === 'number' ? e.status : -1 };
    }
  };
  const listSh = (dir) => runSh(null, buildListScript().replace(`KSU_ROOT=${KSU_ROOT_DIR}`, `KSU_ROOT=${shQuote(dir)}`)).stdout;
  const actionSh = (id, action, dir = modulesDir) => {
    const script = buildModuleActionScript(id, action).replace(`KSU_ROOT=${KSU_ROOT_DIR}`, `KSU_ROOT=${shQuote(dir)}`);
    const r = runSh(null, script);
    return { ...parseActionOutput({ uid: 0, stdout: r.stdout, stderr: r.stderr, code: r.code, timedOut: false }, action), raw: r };
  };

  try {
    // 1) 目录不存在
    const missing = listSh(join(tmp, 'no-such-dir'));
    const parsedMissing = parseModuleList(missing);
    check('真实 sh：模块目录不存在时输出无目录标记', missing.trim() === NODIR && parsedMissing.ok && parsedMissing.noDir);

    // 2) 各种模块
    const pwn = join(tmp, 'pwned');
    const trickyName = "名称|带竖线 '单引号' $(touch " + pwn + ") `touch " + pwn + "` <b>&amp;</b> 🚀 \\n %s";
    const trickyDesc = '描述里有 | 竖线、$HOME、`id`、"双引号"、\\反斜杠 和 emoji 🎉';
    const A = join(modulesDir, 'alpha_mod');
    put(A, 'module.prop', `id=alpha_mod\nname=${trickyName}\nversion=v1.0-测试\nversionCode=100\n# 注释行\nunknown=whatever\nauthor=作者 | 张三\ndescription=${trickyDesc}\nupdateJson=https://example.com/a.json\n`);
    put(A, 'action.sh', '#!/system/bin/sh\necho "action-ok PWD=$(basename "$PWD")"\nexit 0\n');
    put(A, 'webroot/index.html', '<h1>hi</h1>');
    put(A, 'service.sh', '# service\n');
    put(A, 'post-fs-data.sh', '# pfd\n');
    put(A, 'uninstall.sh', '# uninstall\n');

    const B = join(modulesDir, 'beta-mod.v2');
    put(B, 'module.prop', 'name=Beta Mod\nversion=2.0\nversionCode=20\nauthor=Bob\ndescription=disabled one\n');
    put(B, 'disable', '');
    put(B, 'webroot/index.html', 'x');
    put(B, 'skip_mount', '');

    const C = join(modulesDir, 'gamma');
    put(C, 'module.prop', 'name=Gamma\nversion=3\nversionCode=30\n');
    put(C, 'remove', '');

    const D = join(modulesDir, 'delta');
    put(D, 'module.prop', 'name=Delta\nversion=4\nversionCode=40\n');
    put(D, 'update', '');

    // 没有 module.prop 的目录、隐藏目录（非法 ID）、符号链接目录
    mkdirSync(join(modulesDir, 'noprop'));
    put(join(modulesDir, '.hidden'), 'module.prop', 'name=Hidden\n');
    symlinkSync(B, join(modulesDir, 'link_to_beta'));

    // CRLF 的 module.prop
    const E = join(modulesDir, 'crlf_mod');
    put(E, 'module.prop', 'name=CRLF Mod\r\nversion=1.0\r\nversionCode=5\r\nauthor=Win\r\ndescription=带\\r\\n的行\r\n');

    const out = listSh(modulesDir);
    const p = parseModuleList(out);
    check('真实 sh：列表脚本输出能完整解析（6 个合法模块；隐藏目录和软链被跳过）',
      p.ok && !p.noDir && p.modules.length === 6
      && !p.modules.some((m) => m.id === '.hidden' || m.id === 'link_to_beta' || m.id === 'beta-mod.v2_copy'));
    const ids = p.modules.map((m) => m.id);
    check('真实 sh：按状态和名称排序（启用按名称、禁用其次、待删除最后；CRLF 模块名里的 \\r 已去掉）',
      ids.join(',') === 'crlf_mod,delta,noprop,alpha_mod,beta-mod.v2,gamma'
      && p.modules.find((m) => m.id === 'crlf_mod').name === 'CRLF Mod'
      && p.modules.find((m) => m.id === 'crlf_mod').author === 'Win'
      && p.modules.find((m) => m.id === 'crlf_mod').versionCode === '5');
    const a = p.modules.find((m) => m.id === 'alpha_mod');
    check('真实 sh：含 |、单引号、$( )、反引号、<b>、emoji、%s 的模块名原样读出，且没有被当成命令执行',
      a.name === trickyName && a.description === trickyDesc && a.version === 'v1.0-测试' && a.versionCode === '100'
      && a.author === '作者 | 张三' && a.hasUpdateJson === true && !existsSync(pwn));
    check('真实 sh：alpha_mod 的 9 个标志位（无 D/R/U；A/W/S/P/X）', !a.disabled && !a.remove && !a.update && !a.skipMount
      && a.hasAction && a.hasWebUi && a.hasService && a.hasPostFsData && a.hasUninstall);
    const b = p.modules.find((m) => m.id === 'beta-mod.v2');
    check('真实 sh：beta-mod.v2 读出 D/W/M 标志', b.disabled && b.hasWebUi && b.skipMount && !b.hasAction && !b.remove && !b.update);
    check('真实 sh：gamma 读出 R 标志，delta 读出 U 标志，noprop 名称回退为 ID',
      p.modules.find((m) => m.id === 'gamma').remove === true && p.modules.find((m) => m.id === 'delta').update === true
      && p.modules.find((m) => m.id === 'noprop').name === 'noprop');
    check('真实 sh：列表脚本在模块内容有特殊字符时 stderr 为空、退出码为 0',
      (() => { const r = runSh(null, buildListScript().replace(`KSU_ROOT=${KSU_ROOT_DIR}`, `KSU_ROOT=${shQuote(modulesDir)}`)); return r.code === 0 && r.stderr === '' && !existsSync(pwn); })());

    // 3) 标记操作
    const rDisable = actionSh('delta', 'disable');
    check('真实 sh：delta 禁用 → 出现 disable 文件，返回成功', rDisable.ok && existsSync(join(D, 'disable')));
    const afterDisable = parseModuleList(listSh(modulesDir));
    check('真实 sh：再次列表 delta 变成已禁用', afterDisable.modules.find((m) => m.id === 'delta').disabled === true);
    const rEnable = actionSh('delta', 'enable');
    check('真实 sh：delta 启用 → disable 文件被删除，返回成功', rEnable.ok && !existsSync(join(D, 'disable')));
    const rRemove = actionSh('delta', 'remove');
    check('真实 sh：delta 标记删除 → 出现 remove 文件，模块目录和 module.prop 仍在（不是 rm -rf）',
      rRemove.ok && existsSync(join(D, 'remove')) && existsSync(join(D, 'module.prop')));
    const rDisableRemoved = actionSh('delta', 'disable');
    check('真实 sh：待删除的模块不能切换启用状态（退出码 5，提示先取消删除）',
      !rDisableRemoved.ok && rDisableRemoved.code === 5 && rDisableRemoved.text.includes('不能再切换启用状态') && !existsSync(join(D, 'disable')));
    const rUnremove = actionSh('delta', 'unremove');
    check('真实 sh：delta 取消删除 → remove 文件被删除，返回成功', rUnremove.ok && !existsSync(join(D, 'remove')) && existsSync(join(D, 'module.prop')));
    const rEnable2 = actionSh('delta', 'enable');
    check('真实 sh：对本来就没有 disable 标记的模块执行启用也成功', rEnable2.ok);
    const rUnremove2 = actionSh('delta', 'unremove');
    check('真实 sh：对没有 remove 标记的模块执行取消删除也成功', rUnremove2.ok);

    // 4) action.sh
    const rAction = actionSh('alpha_mod', 'action');
    check('真实 sh：action.sh 在模块目录里运行，输出和退出码正确', rAction.ok && rAction.code === 0 && rAction.text === 'action-ok PWD=alpha_mod');
    const rActionDisabled = actionSh('beta-mod.v2', 'action');
    check('真实 sh：已禁用模块拒绝运行 action.sh（退出码 5）', !rActionDisabled.ok && rActionDisabled.code === 5 && rActionDisabled.text.includes('已禁用或正在等待重启'));
    put(join(modulesDir, 'failing'), 'module.prop', 'name=Failing\n');
    put(join(modulesDir, 'failing'), 'action.sh', 'echo "before fail"\necho "to stderr" >&2\nexit 3\n');
    const rActionFail = actionSh('failing', 'action');
    check('真实 sh：action.sh 退出码 3 + stderr → 失败并显示输出、stderr 和退出码',
      !rActionFail.ok && rActionFail.code === 3 && rActionFail.text.includes('before fail') && rActionFail.text.includes('[stderr]\nto stderr') && rActionFail.text.includes('[退出码 3]'));
    put(join(modulesDir, 'noaction'), 'module.prop', 'name=NoAction\n');
    const rNoAction = actionSh('noaction', 'action');
    check('真实 sh：没有 action.sh 的模块返回“这个模块没有 action.sh”（退出码 4）', !rNoAction.ok && rNoAction.code === 4 && rNoAction.text.includes('这个模块没有 action.sh'));
    const rUpdateAction = actionSh('delta', 'action');
    check('真实 sh：等待更新的模块（update 标记）拒绝运行 action.sh', !rUpdateAction.ok && rUpdateAction.code === 5 && rUpdateAction.text.includes('请重启后再运行'));
    const rGone = actionSh('not_there', 'disable');
    check('真实 sh：模块目录不存在时提示可能已被删除（退出码 4）', !rGone.ok && rGone.code === 4 && rGone.text.includes('模块目录不存在'));
    put(join(modulesDir, 'outquote'), 'module.prop', 'name=Out\n');
    put(join(modulesDir, 'outquote'), 'action.sh', 'echo \'$LBP_KSU_RC__99\' "\'"\n');
    const rQuoteOut = actionSh('outquote', 'action');
    check('真实 sh：action.sh 自己输出的文字里带标记样式的内容也不会被误当成退出码（行首换行 + 标记才会被识别）',
      rQuoteOut.ok && rQuoteOut.code === 0 && rQuoteOut.text.includes('$LBP_KSU_RC__99'));

    // 5) 目录为空 / 只有非法目录
    const emptyDir = join(tmp, 'empty-modules');
    mkdirSync(emptyDir);
    const pEmpty = parseModuleList(listSh(emptyDir));
    check('真实 sh：空模块目录 → 解析成功、0 个模块、不是“无目录”', pEmpty.ok && !pEmpty.noDir && pEmpty.modules.length === 0);
    const onlyBad = join(tmp, 'only-bad-modules');
    mkdirSync(join(onlyBad, '.secret'), { recursive: true });
    put(join(onlyBad, '.secret'), 'module.prop', 'name=Secret\n');
    writeFileSync(join(onlyBad, 'plain-file'), 'x');
    const pOnlyBad = parseModuleList(listSh(onlyBad));
    check('真实 sh：只有非法模块目录和普通文件时 → 解析成功、0 个模块', pOnlyBad.ok && !pOnlyBad.noDir && pOnlyBad.modules.length === 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  check('真实 sh：临时测试目录已清理', !existsSync(tmp));
}

/* ============================================================
 * 三、界面行为（JSDOM + 模拟原生桥接）
 * ============================================================ */
const prevWindow = globalThis.window;
const prevDocument = globalThis.document;

/** 模拟原生 ShizukuBridge：维护一份内存里的模块列表，按脚本内容真实地增删标记 */
function makePlugin({ modules = SAMPLE.map((m) => ({ ...m })), withWebUi = true, listResult = null, actionResult = null } = {}) {
  const calls = [];
  let state = modules;
  let mode = 'auto'; // auto | hang | throw | custom
  let customRun = null;
  let pending = [];
  const plugin = {
    status: async () => ({ installed: true, alive: true, granted: true, uid: 0 }),
    run: async (opts) => {
      calls.push({ kind: 'run', ...opts });
      if (mode === 'hang') return new Promise((resolve) => pending.push(resolve));
      if (mode === 'throw') throw new Error('binder 已断开');
      if (mode === 'custom' && customRun) return customRun(opts);
      const script = String(opts && opts.script || '');
      if (script.includes("printf '__LBP_KSU_BEGIN__\\n'")) {
        if (listResult) return typeof listResult === 'function' ? listResult(opts) : listResult;
        return { uid: 0, code: 0, stdout: listStdout(state), stderr: '', timedOut: false };
      }
      if (actionResult) return typeof actionResult === 'function' ? actionResult(opts) : actionResult;
      if (script.includes('sh ./action.sh')) {
        return { uid: 0, code: 0, stdout: '处理完成 1 项\n\n__LBP_KSU_RC__0\n', stderr: '', timedOut: false };
      }
      const idMatch = script.match(/D="\$KSU_ROOT\/"([^\n]+)/);
      const id = idMatch ? idMatch[1].replace(/^'|'$/g, '') : '';
      const m = state.find((x) => x.id === id);
      const setFlag = (letter, on) => {
        if (!m) return;
        const has = m.flags.includes(letter);
        if (on && !has) m.flags += letter;
        if (!on && has) m.flags = m.flags.replace(letter, '');
      };
      if (script.includes('touch "$D/disable"')) setFlag('D', true);
      if (script.includes('rm -f "$D/disable"')) setFlag('D', false);
      if (script.includes('touch "$D/remove"')) setFlag('R', true);
      if (script.includes('rm -f "$D/remove"')) setFlag('R', false);
      return { uid: 0, code: 0, stdout: '__LBP_KSU_OK__\n', stderr: '', timedOut: false };
    },
  };
  if (withWebUi) {
    plugin.openWebUi = async (args) => {
      calls.push({ kind: 'openWebUi', ...args });
      if (mode === 'throw') throw new Error('Activity 启动失败');
      return { opened: true };
    };
  }
  return {
    plugin, calls,
    setMode(next, fn) { mode = next; customRun = fn || null; },
    releaseAll(value = { uid: 0, code: 0, stdout: listStdout(state), stderr: '', timedOut: false }) {
      const list = pending; pending = [];
      list.forEach((resolve) => resolve(value));
    },
    pendingCount: () => pending.length,
    runs: (pred = () => true) => calls.filter((c) => c.kind === 'run' && pred(c)),
    openCalls: () => calls.filter((c) => c.kind === 'openWebUi'),
    setModules(next) { state = next; },
  };
}

function mount(plugin, { visible = false } = {}) {
  const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
  const win = dom.window;
  win.scrollTo = () => {};
  if (plugin) win.Capacitor = { Plugins: { ShizukuBridge: plugin } };
  if (visible) {
    const panel = win.document.querySelector('#panel-ksu');
    panel.hidden = false;
    const tab = win.document.querySelector('#tab-ksu');
    if (tab) tab.setAttribute('aria-selected', 'true');
  }
  globalThis.window = win;
  globalThis.document = win.document;
  const $ = (sel) => win.document.querySelector(sel);
  const $$ = (sel) => Array.from(win.document.querySelectorAll(sel));
  const fireTab = (name) => win.dispatchEvent(new win.CustomEvent('lbp:tab', { detail: { name } }));
  const toasts = () => $$('#toasts .toast').map((el) => el.textContent);
  const card = (id) => $(`.ksu-module[data-module="${id}"]`);
  const button = (id, action) => { const c = card(id); return c ? c.querySelector(`button[data-action="${action}"]`) : null; };
  initKsu();
  return { dom, win, $, $$, fireTab, toasts, card, button };
}

console.log('界面：静态结构与接线');
{
  const dom = new JSDOM(html, { url: 'https://localhost/' });
  const d = dom.window.document;
  check('index.html：有“模块”标签页、图标和面板，面板 aria-labelledby 指向标签页',
    !!d.querySelector('#tab-ksu[data-tab="ksu"]') && !!d.querySelector('#i-module')
    && !!d.querySelector('#panel-ksu') && d.querySelector('#panel-ksu').getAttribute('aria-labelledby') === 'tab-ksu'
    && d.querySelector('#panel-ksu').hasAttribute('hidden'));
  check('index.html：标签栏里“模块”在“命令”后面',
    d.querySelector('#tab-shell').nextElementSibling === d.querySelector('#tab-ksu'));
  check('index.html：有徽标/状态/刷新/输出/列表/空态控件和帮助说明',
    ['#ksuBadge', '#ksuStatus', '#ksuRefresh', '#ksuOutput', '#ksuList', '#ksuEmpty'].every((s) => !!d.querySelector(s))
    && !!d.querySelector('#panel-ksu details.shell-help'));
  const appJs = readFileSync(join(ROOT, 'js', 'app.js'), 'utf8');
  check('js/app.js：TABS 包含 ksu，启动时调用 initKsu()，切换分区时派发 lbp:tab',
    /TABS\s*=\s*\[[^\]]*'ksu'[^\]]*\]/.test(appJs) && appJs.includes('initKsu()') && appJs.includes("new CustomEvent('lbp:tab'")
    && appJs.includes('detail: { name }'));
  const swJs = readFileSync(join(ROOT, 'sw.js'), 'utf8');
  check('sw.js：缓存版本升到 lanpiben-v14，离线清单包含 js/ksu.js、js/fanggeji.js、js/fanggeji-files.js',
    swJs.includes("const CACHE = 'lanpiben-v14'") && swJs.includes("'js/ksu.js'")
    && swJs.includes("'js/fanggeji.js'") && swJs.includes("'js/fanggeji-files.js'"));
  const css = readFileSync(join(ROOT, 'styles.css'), 'utf8');
  check('styles.css：包含模块卡片、状态和危险按钮样式', ['.ksu-card', '.ksu-module', '.ksu-state', '.ksu-danger', '.ksu-empty'].every((s) => css.includes(`${s} `) || css.includes(`${s}{`) || css.includes(`${s},`)));
  check('styles.css：有提权面板 / 防格机卡片和“未安装”徽标样式', css.includes('.esc-card {') && css.includes('.esc-app {') && css.includes('.fg-card {') && css.includes('.fg-log {') && css.includes('.ksu-badge[data-state="empty"]'));
  check('styles.css：提权面板行在窄屏下按钮换行（flex-wrap / column），日志用等宽字体并保留换行', css.includes('.esc-app-side {') && css.includes('white-space: pre-wrap'));
  const ksuSrc = readFileSync(join(ROOT, 'js', 'ksu.js'), 'utf8');
  check('js/ksu.js：内置 Ghostlock 的包名和版本与 APK 一致',
    GHOSTLOCK_PACKAGE === 'dev.pd2118.ghostlock' && GHOSTLOCK_VERSION === '0.6.1-pd2118');
  check('js/ksu.js：initKsu 开头会调用 initEscPanel（面板元素缺失时 initEscPanel 自己返回）',
    /export function initKsu\(\) \{\s*(?:\/\/[^\n]*\n\s*)*initEscPanel\(\);/.test(ksuSrc));
  check('js/ksu.js：不再引用已删除的 ghost* 控件，旧 Ghostlock 常量 / 函数只保留包名和版本', !/ghostBadge|ghostStatus|ghostInstall|ghostOpen|ghostRefresh|initGhostlock|buildGhostView|ghostCapabilities/.test(ksuSrc));
  check('js/ksu.js：ESC_APPS 列了 5 个应用，内置 3 个安装包（ghostlock / iqoo / kernelsu），Shizuku / Stellar 只检测',
    ESC_APPS.length === 5
    && ESC_APPS.filter((a) => a.builtin).map((a) => `${a.id}:${a.builtin}`).join(',') === 'ghostlock:ghostlock.apk,iqoo:iqoo-tool.apk,kernelsu:kernelsu.apk'
    && ESC_APPS.filter((a) => !a.builtin).map((a) => a.packageName).join(',') === 'moe.shizuku.privileged.api,roro.stellar.manager');
  check('js/ksu.js：5 个包名正确（Ghostlock / iQOO 提权工具 / KernelSU / Shizuku / Stellar）',
    ESC_APPS.map((a) => a.packageName).join(',') === 'dev.pd2118.ghostlock,com.iqoo.escalate,me.weishu.kernelsu,moe.shizuku.privileged.api,roro.stellar.manager');
  check('js/ksu.js：iQOO 提权工具标明只适用于 iQOO Neo6 SE，内置版本 1.1', (() => {
    const app = ESC_APPS.find((a) => a.id === 'iqoo');
    return app.packageName === 'com.iqoo.escalate' && app.version === '1.1' && app.note.includes('iQOO Neo6 SE');
  })());
  check('js/ksu.js：KernelSU 内置 v3.3.1', (() => {
    const app = ESC_APPS.find((a) => a.id === 'kernelsu');
    return app.packageName === 'me.weishu.kernelsu' && app.version === 'v3.3.1';
  })());
  check('findEscApp：只认 ESC_APPS 里的 id，其他返回 null', findEscApp('iqoo').name === 'iQOO 提权工具' && findEscApp('nope') === null && findEscApp('__proto__') === null);

  // 提权面板：静态结构（位于“模块”分区最上面，防格机卡片和 KSU 模块卡片之前）
  const escCard = d.querySelector('#panel-ksu #escCard');
  check('index.html：模块分区顶部有提权面板卡片（在 KSU 模块卡片之前），含徽标/状态/自检按钮/应用列表容器',
    !!escCard && escCard.classList.contains('ksu-card') && escCard.classList.contains('esc-card')
    && escCard.nextElementSibling && escCard.nextElementSibling.id === 'fgCard'
    && ['#escBadge', '#escStatus', '#escCheck', '#escList'].every((s) => !!d.querySelector(s))
    && d.querySelector('#escCheck').querySelector('use[href="#i-refresh"]'));
  check('index.html：提权面板不再有旧的 ghost* 控件（已换成 escCard）', !d.querySelector('#ghostCard') && !d.querySelector('#ghostBadge') && !d.querySelector('#ghostList'));
  const escText = escCard ? escCard.textContent : '';
  check('index.html：提权面板写明三个内置应用的包名 / PD2118 / iQOO Neo6 SE / KernelSU 通用 / 自检不弹 root 授权框',
    escText.includes('dev.pd2118.ghostlock') && escText.includes('0.6.1-pd2118') && escText.includes('PD2118')
    && escText.includes('com.iqoo.escalate') && escText.includes('iQOO Neo6 SE')
    && escText.includes('me.weishu.kernelsu') && escText.includes('v3.3.1')
    && escText.includes('按包名') && escText.includes('不弹 root 授权框')
    && escText.includes('点“安装”') && escText.includes('只适用于 iQOO Neo5 活力版') && escText.includes('只适用于 iQOO Neo6 SE')
    && !!escCard.querySelector('details.shell-help'));
  check('index.html：提权面板写明 Shizuku / Stellar 只做检测', escText.includes('Shizuku') && escText.includes('Stellar') && escText.includes('只做检测'));

  // 防格机守护卡片：静态结构
  const fgCard = d.querySelector('#panel-ksu #fgCard');
  check('index.html：提权面板下面是防格机守护卡片，含徽标/状态/安装/检测/卸载控件和日志区',
    !!fgCard && fgCard.classList.contains('ksu-card') && fgCard.classList.contains('fg-card')
    && ['#fgBadge', '#fgStatus', '#fgInstall', '#fgCheck', '#fgRemove', '#fgLog'].every((s) => !!d.querySelector(s))
    && d.querySelector('#fgInstall').querySelector('use[href="#i-download"]')
    && d.querySelector('#fgLog').hasAttribute('hidden') && !!fgCard.querySelector('details.shell-help'));
  const fgText = fgCard ? fgCard.textContent : '';
  check('index.html：防格机卡片说明它拦什么（/data、/dev/block、mkfs）、启发式限制、需要重启生效、日志位置',
    fgText.includes('/data') && fgText.includes('/dev/block') && fgText.includes('mkfs')
    && fgText.includes('启发式') && fgText.includes('不能替代备份') && fgText.includes('重启')
    && fgText.includes('/data/adb/fanggeji/guard.log') && fgText.includes('modules_update/fanggeji') && fgText.includes('fanggeji'));
  const appJs2 = readFileSync(join(ROOT, 'js', 'app.js'), 'utf8');
  check('js/app.js：启动时调用 initFanggeji()（在 initKsu() 之后）', /initKsu\(\),\s*\n\s*initFanggeji\(\),/.test(appJs2));
}

console.log('提权面板：能力检测、状态整理与行渲染（纯函数）');
{
  const noBridge = escCapabilities(null);
  check('没有桥接时所有能力为 false', !noBridge.canCheck && !noBridge.canCheckAll && !noBridge.canInstall && !noBridge.canOpen);
  const full = escCapabilities({ checkApps() {}, appStatus() {}, installApp() {}, openApp() {} });
  check('新版方法都在：canCheck/canCheckAll/canStatus/canInstallApp/canInstall/canOpenApp/canOpen 全为 true',
    full.canCheck && full.canCheckAll && full.canStatus && full.canInstallApp && full.canInstall && full.canOpenApp && full.canOpen);
  const legacy = escCapabilities({ ghostlockStatus() {}, installGhostlock() {}, openGhostlock() {} });
  check('旧版插件只有 ghostlock 三方法：canCheck/canInstall/canOpen 为 true，但 canCheckAll/canCheckApp/canInstallApp/canOpenApp 为 false',
    legacy.canCheck && legacy.canInstall && legacy.canOpen && !legacy.canCheckAll && !legacy.canStatus && !legacy.canInstallApp && !legacy.canOpenApp);
  const partial = escCapabilities({ checkApps() {}, appStatus: 'x', installApp: 1, openApp() {} });
  check('只认函数：非函数不算能力', partial.canCheckAll && !partial.canStatus && !partial.canInstallApp && !partial.canInstall && partial.canOpenApp && partial.canOpen);
  const old = escCapabilities({ status() {}, run() {}, openWebUi() {} });
  check('1.0.2 旧插件（只有 status/run/openWebUi）没有任何提权面板能力', !old.canCheck && !old.canInstall && !old.canOpen);
  check('escCapabilities 不修改传入对象也不抛错', (() => { try { escCapabilities(undefined); escCapabilities('x'); return true; } catch (_) { return false; } })());

  const map = indexAppStatuses({ ok: true, results: [
    { packageName: 'dev.pd2118.ghostlock', installed: true, versionName: '0.6.1-pd2118', canInstall: true },
    { packageName: ' com.iqoo.escalate ', installed: false },
    null, {}, { packageName: '' }, 'x',
  ] });
  check('indexAppStatuses：按包名建映射，空包名 / 非对象条目被忽略，包名两端空格去掉',
    map['dev.pd2118.ghostlock'].installed === true && map['com.iqoo.escalate'].installed === false && Object.keys(map).length === 2);
  check('indexAppStatuses：也接受直接传数组，异常输入返回空映射', indexAppStatuses([{ packageName: 'a.b', installed: true }])['a.b'].installed === true
    && Object.keys(indexAppStatuses(null)).length === 0 && Object.keys(indexAppStatuses('x')).length === 0 && Object.keys(indexAppStatuses({ results: 'x' })).length === 0);

  const ghost = ESC_APPS.find((a) => a.id === 'ghostlock');
  const iqoo = ESC_APPS.find((a) => a.id === 'iqoo');
  const ksuApp = ESC_APPS.find((a) => a.id === 'kernelsu');
  const shizuku = ESC_APPS.find((a) => a.id === 'shizuku');

  const wait = buildEscAppView(ghost, { loaded: false });
  check('未检测（loaded=false）：徽标“未检测”/idle，提示等待自检，不能打开', wait.badge === '未检测' && wait.badgeState === 'idle' && wait.status.includes('等待自检') && !wait.canOpen && !wait.installed);
  const unsup = buildEscAppView(ghost, { unsupported: true });
  check('插件不支持：徽标“插件不支持”/idle，提示更新 APK', unsup.badge === '插件不支持' && unsup.badgeState === 'idle' && unsup.status.includes('更新蓝皮本 APK') && !unsup.canOpen);

  const missing = buildEscAppView(ghost, { loaded: true, installed: false, canInstallNow: true });
  check('内置应用未安装：徽标“未安装”/empty，提示包名、内置版本和“点安装”确认，可打开=false',
    missing.badge === '未安装' && missing.badgeState === 'empty' && missing.status.includes('dev.pd2118.ghostlock')
    && missing.status.includes('内置的 0.6.1-pd2118') && missing.status.includes('点“安装”确认') && !missing.canOpen && !missing.status.includes('未知应用'));
  const noPerm = buildEscAppView(ghost, { loaded: true, installed: false, canInstallNow: false });
  check('内置应用未安装且未允许安装未知应用：提示会先打开设置页，canInstallNow=false', noPerm.canInstallNow === false && noPerm.status.includes('还没有允许蓝皮本安装未知应用') && noPerm.status.includes('设置页'));

  const has = buildEscAppView(ghost, { loaded: true, installed: true, versionName: '0.6.1-pd2118' });
  check('内置应用已安装：徽标“已安装”/ready，显示版本号，可打开，提示可打开或覆盖安装',
    has.badge === '已安装' && has.badgeState === 'ready' && has.installed && has.versionName === '0.6.1-pd2118'
    && has.status.includes('已检测到 Ghostlock 0.6.1-pd2118') && has.status.includes('点“打开”') && has.status.includes('覆盖安装') && has.canOpen);
  const hasNoVer = buildEscAppView(iqoo, { loaded: true, installed: true, versionName: '  ' });
  check('已安装但没返回版本号：不显示多余空格，仍可打开', hasNoVer.badge === '已安装' && hasNoVer.status.startsWith('已检测到 iQOO 提权工具。') && hasNoVer.canOpen);
  const hasKsu = buildEscAppView(ksuApp, { loaded: true, installed: true, versionName: 'v3.3.1' });
  check('KernelSU 已安装：显示版本 v3.3.1', hasKsu.status.includes('KernelSU v3.3.1') && hasKsu.canOpen);

  const shMissing = buildEscAppView(shizuku, { loaded: true, installed: false });
  check('仅检测应用未安装：提示没有内置安装包、请自行安装后点自检',
    shMissing.badge === '未安装' && shMissing.status.includes('没有内置安装包') && shMissing.status.includes('请自行安装后点“自检”') && !shMissing.canOpen);

  const busyIns = buildEscAppView(ghost, { loaded: true, installed: false, busy: 'install' });
  check('安装中：徽标“安装中”/loading，状态说明正在把内置安装包交给系统安装器',
    busyIns.badge === '安装中' && busyIns.badgeState === 'loading' && busyIns.status.includes('正在把内置的 0.6.1-pd2118 安装包交给系统安装器'));
  const busyOld = buildEscAppView(ghost, { loaded: true, installed: true, versionName: '0.6.1-pd2118', busy: 'install' });
  check('已安装时重新安装：徽标仍“已安装”，不会闪成“安装中”', busyOld.badge === '已安装' && busyOld.badgeState === 'ready');
  const busyOpen = buildEscAppView(iqoo, { loaded: true, installed: true, versionName: '1.1', busy: 'open' });
  check('打开中：状态显示正在打开 iQOO 提权工具', busyOpen.status === '正在打开 iQOO 提权工具…' && !busyOpen.canOpen);

  const withMsg = buildEscAppView(ghost, { loaded: true, installed: false, msg: '自定义提示', msgError: true });
  check('有操作消息时优先显示消息并带上 msgError 标记', withMsg.status === '自定义提示' && withMsg.msgError === true && withMsg.badge === '未安装');

  check('状态为 null 或非对象：当作尚未检测到（不抛错、不会显示已安装）', buildEscAppView(ghost, null).badge === '未安装' && !buildEscAppView(ghost, null).installed && buildEscAppView(ghost, 'x').badge === '未安装');
  const weird = buildEscAppView(ghost, { loaded: true, installed: 'yes', versionName: 123 });
  check('installed 不是真正的 true 时不算已安装，版本号非字符串忽略', weird.installed === false && weird.badge === '未安装' && weird.versionName === '');
  const clean = buildEscAppView(ghost, { loaded: true, installed: true, versionName: ' 0.6.1-pd2118 ' });
  check('版本号两端空格会被去掉', clean.versionName === '0.6.1-pd2118');

  const html1 = renderEscApp(ghost, missing, { canInstall: true, canOpen: false });
  check('renderEscApp：内置应用未安装时渲染“安装”和禁用的“打开”按钮，带 data-esc/data-app',
    html1.includes('data-esc="install" data-app="ghostlock"') && html1.includes('data-esc="open" data-app="ghostlock" disabled')
    && html1.includes('>安装</button>') && html1.includes('<code>dev.pd2118.ghostlock</code>') && html1.includes('内置 0.6.1-pd2118'));
  const html2 = renderEscApp(ghost, has, { canInstall: true, canOpen: true });
  check('renderEscApp：已安装时安装按钮变“重新安装”、打开按钮可用，data-state=installed',
    html2.includes('data-state="installed"') && html2.includes('>重新安装</button>') && html2.includes('data-esc="open" data-app="ghostlock">打开</button>'));
  const html3 = renderEscApp(shizuku, shMissing, { canInstall: false, canOpen: false });
  check('renderEscApp：仅检测应用没有安装按钮，只渲染禁用的“打开”', !html3.includes('data-esc="install"') && html3.includes('data-esc="open" data-app="shizuku" disabled') && html3.includes('仅检测'));
  const html4 = renderEscApp(ghost, { ...has, msgError: true, status: '<b>x</b>' }, { busy: true, canInstall: true, canOpen: true });
  check('renderEscApp：busy 时所有按钮禁用并标 data-busy=true；错误消息标 is-error，文本被转义',
    html4.includes('data-busy="true"') && (html4.match(/ disabled>/g) || []).length === 2 && html4.includes('esc-app-state is-error') && html4.includes('&lt;b&gt;x&lt;/b&gt;') && !html4.includes('<b>x</b>'));
  check('renderEscApp：canInstall=false 时安装按钮禁用、canOpen=false 时打开按钮禁用',
    renderEscApp(ghost, missing, { canInstall: false, canOpen: false }).match(/ disabled>/g)?.length === 2);

  check('提示文案常量都是非空中文并指向正确操作',
    ESC_INSTALL_TEXT.includes('系统安装器') && ESC_INSTALL_TEXT.includes('点“安装”确认')
    && ESC_NEED_PERMISSION_TEXT.includes('未知应用') && ESC_UNSUPPORTED_TEXT.includes('更新') && ESC_WEB_TEXT.includes('网页环境'));
}

console.log('界面：普通网页（没有原生桥接）');
{
  const ui = mount(null);
  check('没有桥接：徽标“网页不可用”、状态 web、刷新按钮禁用',
    ui.$('#ksuBadge').textContent === '网页不可用' && ui.$('#ksuBadge').dataset.state === 'web' && ui.$('#ksuRefresh').disabled);
  check('没有桥接：说明提到原生桥接、APK 和 /data/adb/modules',
    ui.$('#ksuStatus').textContent.includes('原生桥接') && ui.$('#ksuStatus').textContent.includes('APK') && ui.$('#ksuStatus').textContent.includes('/data/adb/modules'));
  check('没有桥接：状态不是错误色、列表和空态都隐藏', !ui.$('#ksuStatus').classList.contains('is-error') && ui.$('#ksuList').hidden && ui.$('#ksuEmpty').hidden);
  ui.fireTab('ksu');
  await sleep(10);
  ui.$('#ksuRefresh').click();
  await sleep(10);
  check('没有桥接：切过去或点刷新仍然保持网页不可用', ui.$('#ksuBadge').dataset.state === 'web' && ui.$('#ksuRefresh').disabled);
}

console.log('界面：按需加载与列表渲染');
{
  const mock = makePlugin({ withWebUi: true });
  const ui = mount(mock.plugin);
  check('有桥接但还没切到“模块”：徽标“未读取”，刷新按钮可用，尚未执行任何 root 命令',
    ui.$('#ksuBadge').textContent === '未读取' && ui.$('#ksuBadge').dataset.state === 'idle' && !ui.$('#ksuRefresh').disabled && mock.runs().length === 0);
  ui.fireTab('notes');
  ui.fireTab('shell');
  await sleep(15);
  check('切到其他分区不会触发读取', mock.runs().length === 0);
  ui.fireTab('ksu');
  await waitFor('读取模块列表', () => ui.$('#ksuBadge').dataset.state === 'ready');
  const listCalls = mock.runs((c) => c.script.includes('__LBP_KSU_BEGIN__'));
  check('第一次切到“模块”自动读取一次，使用 root 模式、60 秒超时、读取列表脚本',
    mock.runs().length === 1 && listCalls.length === 1 && listCalls[0].mode === 'root' && listCalls[0].timeoutMs === 60000
    && listCalls[0].script.includes('KSU_ROOT=/data/adb/modules'));
  check('读取成功：徽标“4 个模块”、状态 ready、汇总正确',
    ui.$('#ksuBadge').textContent === '4 个模块' && ui.$('#ksuBadge').dataset.state === 'ready'
    && ui.$('#ksuStatus').textContent.includes('共 4 个模块：已启用 2 · 已禁用 1 · 待删除 1 · 待更新 1'));
  check('列表显示 4 张模块卡片，顺序为启用、禁用、待删除',
    ui.$$('.ksu-module').map((el) => el.dataset.module).join(',') === 'update_mod,ksu_sample,disabled_mod,remove_mod');
  check('列表可见、空态隐藏、输出区仍隐藏', !ui.$('#ksuList').hidden && ui.$('#ksuEmpty').hidden && ui.$('#ksuOutput').hidden);
  check('模块名称里的 HTML 被当成文字显示（不生成 <b> 标签）',
    ui.card('ksu_sample').querySelector('b') === null
    && ui.card('ksu_sample').querySelector('.ksu-module-name').textContent === '示例模块 <b>粗</b>');
  check('模块描述里的 HTML 被当成文字显示（不生成 <img> 标签）',
    ui.$('#ksuList').querySelector('img') === null
    && ui.card('ksu_sample').querySelector('.ksu-module-desc').textContent === '第一行\n第二行 <img src=x onerror=alert(1)>');
  check('元信息显示版本 (versionCode)、作者和模块 ID',
    ui.card('ksu_sample').querySelector('.ksu-meta').textContent.includes('v1.2.3 (12)')
    && ui.card('ksu_sample').querySelector('.ksu-meta').textContent.includes('作者 张三')
    && ui.card('ksu_sample').querySelector('.ksu-meta code').textContent === 'ksu_sample');
  const tagsOf = (id) => Array.from(ui.card(id).querySelectorAll('.ksu-tag')).map((el) => el.textContent);
  check('启用模块显示“已启用”，标签包含 WebUI / action.sh / service.sh（没有“待更新”）',
    ui.card('ksu_sample').querySelector('.ksu-state').textContent === '已启用'
    && ['WebUI', 'action.sh', 'service.sh'].every((t) => tagsOf('ksu_sample').includes(t)) && !tagsOf('ksu_sample').includes('待更新'));
  check('待更新模块带“待更新”和“WebUI”标签，不计入禁用',
    tagsOf('update_mod').includes('待更新') && tagsOf('update_mod').includes('WebUI') && ui.card('update_mod').dataset.state === 'active'
    && ui.card('update_mod').querySelector('.ksu-state').textContent === '已启用');
  check('禁用模块显示“已禁用”，带“重启后生效”和“WebUI”“跳过挂载”标签',
    ui.card('disabled_mod').dataset.state === 'disabled' && ui.card('disabled_mod').querySelector('.ksu-state').textContent === '已禁用'
    && ['重启后生效', 'WebUI', '跳过挂载'].every((t) => Array.from(ui.card('disabled_mod').querySelectorAll('.ksu-tag')).some((el) => el.textContent === t)));
  check('待删除模块显示“待删除”和“重启后删除”标签', ui.card('remove_mod').dataset.state === 'remove'
    && ui.card('remove_mod').querySelector('.ksu-state').textContent === '待删除'
    && Array.from(ui.card('remove_mod').querySelectorAll('.ksu-tag')).some((el) => el.textContent === '重启后删除'));

  // 按钮可用性
  check('启用模块：禁用 / 运行 action.sh / 打开 WebUI / 删除 四个按钮都可用',
    ['disable', 'action', 'webui', 'remove'].every((a) => ui.button('ksu_sample', a) && !ui.button('ksu_sample', a).disabled)
    && !ui.button('ksu_sample', 'enable') && !ui.button('ksu_sample', 'unremove'));
  check('禁用模块：启用和删除可用，WebUI 禁用并说明“启用并重启后才能打开 WebUI”',
    !ui.button('disabled_mod', 'enable').disabled && !ui.button('disabled_mod', 'remove').disabled
    && ui.button('disabled_mod', 'disable') === null && ui.button('disabled_mod', 'action') === null
    && ui.button('disabled_mod', 'webui').disabled && ui.button('disabled_mod', 'webui').title === '启用并重启后才能打开 WebUI');
  check('待更新模块：禁用可用（没有 action.sh 按钮），WebUI 禁用并说明“重启完成更新后才能打开 WebUI”',
    !ui.button('update_mod', 'disable').disabled && ui.button('update_mod', 'action') === null
    && ui.button('update_mod', 'webui').disabled && ui.button('update_mod', 'webui').title === '重启完成更新后才能打开 WebUI');
  check('待删除模块：只有“取消删除”按钮',
    ui.card('remove_mod').querySelectorAll('button').length === 1 && !!ui.button('remove_mod', 'unremove') && !ui.button('remove_mod', 'remove') && !ui.button('remove_mod', 'webui'));

  ui.fireTab('ksu');
  await sleep(20);
  check('再次切到“模块”不会重复读取', mock.runs().length === 1);
  ui.$('#ksuRefresh').click();
  await waitFor('手动刷新完成', () => ui.$('#ksuBadge').dataset.state === 'ready' && mock.runs().length === 2);
  check('点“刷新模块”会重新读取', mock.runs().length === 2 && ui.$('#ksuBadge').textContent === '4 个模块');

  console.log('界面：禁用 / 启用（重启后生效）');
  ui.button('ksu_sample', 'disable').click();
  await waitFor('禁用后列表刷新', () => ui.card('ksu_sample') && ui.card('ksu_sample').dataset.state === 'disabled' && ui.$('#ksuBadge').dataset.state === 'ready');
  const disableCall = mock.runs((c) => c.script.includes('touch "$D/disable"'))[0];
  check('点“禁用”：以 root 模式、30 秒超时执行写 disable 标记的脚本',
    !!disableCall && disableCall.mode === 'root' && disableCall.timeoutMs === 30000 && disableCall.script.includes(`D="$KSU_ROOT/"'ksu_sample'`)
    && disableCall.script.includes('__LBP_KSU_OK__'));
  check('禁用成功后刷新列表：卡片变成“已禁用”，按钮变成“启用”，toast 提示重启后生效',
    ui.card('ksu_sample').querySelector('.ksu-state').textContent === '已禁用' && !!ui.button('ksu_sample', 'enable')
    && !ui.button('ksu_sample', 'enable').disabled && ui.button('ksu_sample', 'webui').disabled
    && ui.toasts().some((t) => t.includes('已禁用') && t.includes('示例模块 <b>粗</b>') && t.includes('重启后生效'))
    && ui.$('#ksuStatus').textContent.includes('共 4 个模块：已启用 1 · 已禁用 2 · 待删除 1 · 待更新 1'));
  check('禁用操作只发了一次操作脚本（外加一次刷新列表）', mock.runs((c) => c.script.includes('touch "$D/disable"')).length === 1);

  // 启用：禁用后再启用，回到启用状态
  ui.button('ksu_sample', 'enable').click();
  await waitFor('重新启用', () => ui.card('ksu_sample').dataset.state === 'active' && ui.$('#ksuBadge').dataset.state === 'ready');
  const enableCall = mock.runs((c) => c.script.includes('rm -f "$D/disable"')).slice(-1)[0];
  check('点“启用”：脚本删除 disable 标记，完成后恢复“已启用”，toast 提示重启后生效',
    !!enableCall && enableCall.script.includes(`D="$KSU_ROOT/"'ksu_sample'`) && enableCall.timeoutMs === 30000
    && ui.card('ksu_sample').querySelector('.ksu-state').textContent === '已启用' && !ui.button('ksu_sample', 'webui').disabled
    && ui.toasts().some((t) => t.includes('已启用') && t.includes('重启后生效')));
  // 把 removed 的模块也恢复原状（上面只动了 ksu_sample）

  console.log('界面：运行 action.sh');
  const runsBeforeAction = mock.runs().length;
  ui.button('ksu_sample', 'action').click();
  await waitFor('action.sh 完成并刷新', () => !ui.$('#ksuOutput').hidden && ui.toasts().some((t) => t.includes('action.sh 执行完成')) && ui.$('#ksuBadge').dataset.state === 'ready');
  const actionCall = mock.runs((c) => c.script.includes('sh ./action.sh')).slice(-1)[0];
  check('点“运行 action.sh”：以 root 模式、60 秒超时执行 action 脚本',
    !!actionCall && actionCall.mode === 'root' && actionCall.timeoutMs === 60000 && actionCall.script.includes(`D="$KSU_ROOT/"'ksu_sample'`)
    && actionCall.script.includes('cd "$D" || exit 9'));
  check('输出区显示脚本输出（去掉标记，不含 RC 标记），不是错误样式',
    ui.$('#ksuOutput').textContent === '$ sh action.sh · 示例模块 <b>粗</b>\n处理完成 1 项'
    && !ui.$('#ksuOutput').classList.contains('is-error'));
  check('action.sh 完成后列表会刷新一次', mock.runs().length === runsBeforeAction + 2);
  check('状态文字恢复为模块汇总', ui.$('#ksuBadge').dataset.state === 'ready' && ui.$('#ksuStatus').textContent.includes('共 4 个模块'));

  console.log('界面：删除（确认 / 取消 / 取消删除）');
  const runsBeforeRemove = mock.runs().length;
  ui.button('ksu_sample', 'remove').click();
  await waitFor('删除确认框出现', () => !ui.$('#dialog').hidden);
  check('点“删除”先弹确认框：标题含模块名，说明写入 remove 标记、重启后删除、可取消删除',
    ui.$('#dialogTitle').textContent === '删除模块「示例模块 <b>粗</b>」？'
    && ui.$('#dialogMsg').textContent.includes('remove 标记') && ui.$('#dialogMsg').textContent.includes('下次重启后')
    && ui.$('#dialogMsg').textContent.includes('/data/adb/modules/ksu_sample') && ui.$('#dialogMsg').textContent.includes('取消删除')
    && ui.$('#dialogOk').textContent === '标记删除');
  await sleep(20);
  check('确认框出现时还没有执行任何操作脚本', mock.runs().length === runsBeforeRemove);
  ui.$('#dialogCancel').click();
  await sleep(30);
  check('点“取消”：确认框关闭，不执行删除，模块仍是启用状态',
    ui.$('#dialog').hidden && mock.runs().length === runsBeforeRemove && ui.card('ksu_sample').dataset.state === 'active');

  ui.button('ksu_sample', 'remove').click();
  await waitFor('再次出现确认框', () => !ui.$('#dialog').hidden);
  ui.$('#dialogOk').click();
  await waitFor('删除后刷新', () => ui.card('ksu_sample') && ui.card('ksu_sample').dataset.state === 'remove' && ui.$('#ksuBadge').dataset.state === 'ready');
  const removeCall = mock.runs((c) => c.script.includes('touch "$D/remove"')).slice(-1)[0];
  check('点“标记删除”：以 root 模式、30 秒超时写入 remove 标记（不包含 rm -rf）',
    !!removeCall && removeCall.mode === 'root' && removeCall.timeoutMs === 30000 && removeCall.script.includes(`D="$KSU_ROOT/"'ksu_sample'`)
    && !removeCall.script.includes('rm -rf'));
  check('删除成功后卡片变成“待删除”，只剩“取消删除”按钮，toast 提示重启后生效',
    ui.$('#dialog').hidden && ui.card('ksu_sample').querySelector('.ksu-state').textContent === '待删除'
    && ui.card('ksu_sample').querySelectorAll('button').length === 1 && !!ui.button('ksu_sample', 'unremove')
    && ui.toasts().some((t) => t.includes('已标记删除') && t.includes('重启后生效')));
  check('列表中待删除模块排在最后', ui.$$('.ksu-module').slice(-1)[0].dataset.module === 'ksu_sample');

  ui.button('ksu_sample', 'unremove').click();
  await waitFor('取消删除后刷新', () => ui.card('ksu_sample').dataset.state === 'active' && ui.$('#ksuBadge').dataset.state === 'ready');
  const unremoveCall = mock.runs((c) => c.script.includes('rm -f "$D/remove"')).slice(-1)[0];
  check('点“取消删除”：脚本删除 remove 标记，模块恢复“已启用”，toast 提示已取消删除',
    !!unremoveCall && unremoveCall.script.includes(`D="$KSU_ROOT/"'ksu_sample'`) && ui.card('ksu_sample').querySelector('.ksu-state').textContent === '已启用'
    && ui.toasts().some((t) => t.includes('已取消删除') && !t.includes('重启后生效')));

  console.log('界面：打开模块 WebUI');
  const openBefore = mock.openCalls().length;
  ui.button('ksu_sample', 'webui').click();
  await waitFor('WebUI 打开完成', () => mock.openCalls().length === openBefore + 1 && ui.$('#ksuStatus').textContent.includes('已打开'));
  const openArgs = mock.openCalls().slice(-1)[0];
  check('点“打开 WebUI”：把模块 ID、名称、版本、versionCode、作者、描述传给原生 openWebUi',
    openArgs.moduleId === 'ksu_sample' && openArgs.name === '示例模块 <b>粗</b>' && openArgs.version === '1.2.3'
    && openArgs.versionCode === '12' && openArgs.author === '张三' && openArgs.description.includes('<img src=x onerror=alert(1)>'));
  check('打开后状态说明“已打开 … 按返回键回到这里”，按钮恢复可用',
    ui.$('#ksuStatus').textContent === '已打开「示例模块 <b>粗</b>」的 WebUI，按返回键回到这里。'
    && !ui.$('#ksuStatus').classList.contains('is-error') && !ui.$('#ksuRefresh').disabled && !ui.button('ksu_sample', 'webui').disabled);

  console.log('界面：读取中（busy）与重复点击');
  mock.setMode('hang');
  const runsBeforeBusy = mock.runs().length;
  ui.$('#ksuRefresh').click();
  await sleep(20);
  check('读取中：徽标“读取中…”、状态 loading、列表清空、刷新按钮和模块按钮全部禁用',
    ui.$('#ksuBadge').textContent === '读取中…' && ui.$('#ksuBadge').dataset.state === 'loading' && ui.$('#ksuRefresh').disabled
    && ui.$('#ksuList').hidden && ui.$('#ksuStatus').textContent.includes('正在读取模块列表')
    && ui.$('#ksuStatus').textContent.includes('su 授权框'));
  ui.$('#ksuRefresh').click();
  // 读取中列表已经清空，没有可点的模块按钮：直接再派发一次 lbp:tab 也不应重复执行
  ui.fireTab('ksu');
  await sleep(20);
  check('读取中重复点刷新 / 切分区不会重复执行脚本', mock.runs().length === runsBeforeBusy + 1 && mock.pendingCount() === 1);
  mock.releaseAll({ uid: 0, code: 0, stdout: listStdout(SAMPLE), stderr: '', timedOut: false });
  await waitFor('读取完成', () => ui.$('#ksuBadge').dataset.state === 'ready');
  check('读取完成后恢复列表和按钮', ui.$('#ksuBadge').textContent === '4 个模块' && ui.$$('.ksu-module').length === 4
    && !ui.$('#ksuRefresh').disabled && !ui.button('ksu_sample', 'disable').disabled);
  mock.setMode('auto');
}

console.log('界面：失败情况（su 拒绝 / 超时 / 抛错 / 脚本不完整）');
{
  let mode = 'denied';
  const mock = makePlugin({ withWebUi: true });
  mock.setMode('custom', () => {
    if (mode === 'denied') return { uid: 2000, code: 1, stdout: '', stderr: 'Permission denied', timedOut: false };
    if (mode === 'timeout') return { uid: -1, code: -1, stdout: '', stderr: '', timedOut: true };
    if (mode === 'incomplete') return { uid: 0, code: 0, stdout: `__LBP_KSU_BEGIN__\n${moduleLine({ id: 'half', flags: '' })}\n`, stderr: '', timedOut: false };
    if (mode === 'nodir') return { uid: 0, code: 0, stdout: `${NODIR}\n`, stderr: '', timedOut: false };
    if (mode === 'empty') return { uid: 0, code: 0, stdout: `${BEGIN}\n${END}\n`, stderr: '', timedOut: false };
    if (mode === 'notlist') throw new Error('binder 已断开');
    return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
  });
  const ui = mount(mock.plugin);
  ui.fireTab('ksu');
  await waitFor('su 被拒绝', () => ui.$('#ksuBadge').dataset.state === 'error');
  check('su 被拒绝：徽标“读取失败”、错误样式、说明没有拿到 Root 权限并带 stderr',
    ui.$('#ksuBadge').textContent === '读取失败' && ui.$('#ksuStatus').classList.contains('is-error')
    && ui.$('#ksuStatus').textContent.includes('读取模块失败：没有拿到 Root 权限：Permission denied')
    && ui.$('#ksuList').hidden && ui.$('#ksuEmpty').hidden && !ui.$('#ksuRefresh').disabled);

  mode = 'timeout';
  ui.$('#ksuRefresh').click();
  await waitFor('su 超时', () => ui.$('#ksuStatus').textContent.includes('超时'));
  check('su 授权超时：提示去 su 弹窗点“允许”后重试，徽标仍是读取失败',
    ui.$('#ksuStatus').textContent.includes('读取模块失败：等待 Root 授权超时：如果是第一次使用，请在 su 弹窗里点“允许”后重试')
    && ui.$('#ksuBadge').dataset.state === 'error' && !ui.$('#ksuRefresh').disabled);

  mode = 'incomplete';
  ui.$('#ksuRefresh').click();
  await sleep(30);
  check('列表输出不完整（缺少结束标记）：按失败处理并说明原因',
    ui.$('#ksuBadge').dataset.state === 'error' && ui.$('#ksuStatus').textContent.includes('没有读到完整的模块列表'));

  mode = 'notlist';
  mute();
  ui.$('#ksuRefresh').click();
  await waitFor('桥接抛错', () => ui.$('#ksuStatus').textContent.includes('binder 已断开'));
  unmute();
  check('桥接抛错：显示错误信息，不残留 busy 状态，刷新按钮可再点',
    ui.$('#ksuBadge').dataset.state === 'error' && ui.$('#ksuStatus').textContent.includes('读取模块失败：binder 已断开')
    && !ui.$('#ksuRefresh').disabled && ui.$('#ksuBadge').textContent === '读取失败');

  mode = 'nodir';
  ui.$('#ksuRefresh').click();
  await waitFor('没有模块目录', () => ui.$('#ksuBadge').dataset.state === 'empty');
  check('没有 /data/adb/modules：徽标“未发现 KSU”、不是错误、列表隐藏、空态不显示',
    ui.$('#ksuBadge').textContent === '未发现 KSU' && ui.$('#ksuList').hidden && ui.$('#ksuEmpty').hidden
    && !ui.$('#ksuStatus').classList.contains('is-error') && ui.$('#ksuStatus').textContent.includes('KernelSU / APatch'));

  mode = 'empty';
  ui.$('#ksuRefresh').click();
  await waitFor('0 个模块', () => ui.$('#ksuBadge').textContent === '0 个模块');
  check('0 个模块：徽标“0 个模块”、列表隐藏、显示空态文字',
    ui.$('#ksuBadge').dataset.state === 'empty' && ui.$('#ksuList').hidden && !ui.$('#ksuEmpty').hidden
    && ui.$('#ksuEmpty').textContent === '还没有安装任何模块。');

  mode = 'ok';
  ui.$('#ksuRefresh').click();
  await waitFor('恢复正常', () => ui.$('#ksuBadge').dataset.state === 'ready' && ui.$$('.ksu-module').length === 4);
  check('刷新恢复正常：错误样式和空态消失，重新显示 4 个模块',
    !ui.$('#ksuStatus').classList.contains('is-error') && ui.$('#ksuEmpty').hidden && !ui.$('#ksuList').hidden
    && ui.$('#ksuStatus').textContent.includes('共 4 个模块'));
}

console.log('界面：操作失败（su 拒绝 / 超时 / ERR 标记 / action 退出码非 0）');
{
  const mock = makePlugin({ withWebUi: true });
  const ui = mount(mock.plugin);
  ui.fireTab('ksu');
  await waitFor('初始读取', () => ui.$('#ksuBadge').dataset.state === 'ready');

  // 禁用被拒绝
  mock.setMode('custom', (opts) => {
    if (opts.script.includes('__LBP_KSU_BEGIN__')) return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
    return { uid: 2000, code: 1, stdout: '', stderr: 'Permission denied', timedOut: false };
  });
  mute();
  ui.button('ksu_sample', 'disable').click();
  await waitFor('禁用失败', () => ui.$('#ksuStatus').textContent.includes('操作失败'));
  unmute();
  check('禁用时 su 被拒绝：状态显示“操作失败：没有拿到 Root 权限…”，错误样式，toast“操作失败”，列表恢复可点',
    ui.$('#ksuStatus').textContent === '操作失败：没有拿到 Root 权限：Permission denied' && ui.$('#ksuStatus').classList.contains('is-error')
    && ui.toasts().some((t) => t === '操作失败') && !ui.button('ksu_sample', 'disable').disabled && !ui.$('#ksuRefresh').disabled);

  // 禁用脚本返回 ERR 标记
  mock.setMode('custom', (opts) => {
    if (opts.script.includes('__LBP_KSU_BEGIN__')) return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
    return { uid: 0, code: 6, stdout: '\n__LBP_KSU_ERR__无法创建 disable 标记（没有写入权限）\n', stderr: '', timedOut: false };
  });
  ui.button('ksu_sample', 'disable').click();
  await waitFor('禁用脚本报错', () => ui.$('#ksuStatus').textContent.includes('无法创建 disable 标记'));
  check('脚本输出 ERR 标记：显示标记后的原因，toast“操作失败”',
    ui.$('#ksuStatus').textContent === '操作失败：无法创建 disable 标记（没有写入权限）' && ui.$('#ksuStatus').classList.contains('is-error')
    && ui.$$('#toasts .toast').filter((el) => el.textContent === '操作失败').length >= 2);

  // 删除被拒绝（确认框点确定后 su 超时）
  mock.setMode('custom', (opts) => {
    if (opts.script.includes('__LBP_KSU_BEGIN__')) return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
    return { uid: -1, code: -1, stdout: '', stderr: '', timedOut: true };
  });
  ui.button('ksu_sample', 'remove').click();
  await waitFor('确认框', () => !ui.$('#dialog').hidden);
  ui.$('#dialogOk').click();
  await waitFor('删除超时', () => ui.$('#ksuStatus').textContent.includes('等待 Root 授权超时'));
  check('标记删除超时：提示 su 授权超时，模块没有被标记删除',
    ui.$('#ksuStatus').textContent.includes('操作失败：等待 Root 授权超时') && ui.card('ksu_sample').dataset.state === 'active' && ui.$('#dialog').hidden);

  // action.sh 退出码非 0
  mock.setMode('custom', (opts) => {
    if (opts.script.includes('__LBP_KSU_BEGIN__')) return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
    return { uid: 0, code: 7, stdout: '第一行输出\n第二行\n\n__LBP_KSU_RC__7\n', stderr: '', timedOut: false };
  });
  ui.button('ksu_sample', 'action').click();
  await waitFor('action 失败', () => ui.$('#ksuStatus').textContent.includes('action.sh 失败'));
  check('action.sh 退出码非 0：输出区显示输出和退出码并标红，状态显示失败，toast“action.sh 执行失败”，列表仍刷新',
    ui.$('#ksuOutput').hidden === false && ui.$('#ksuOutput').classList.contains('is-error')
    && ui.$('#ksuOutput').textContent === '$ sh action.sh · 示例模块 <b>粗</b>\n第一行输出\n第二行\n[退出码 7]'
    && ui.$('#ksuStatus').textContent === '运行「示例模块 <b>粗</b>」的 action.sh 失败（退出码 7）'
    && ui.$('#ksuStatus').classList.contains('is-error')
    && ui.toasts().some((t) => t === 'action.sh 执行失败') && ui.$('#ksuBadge').dataset.state === 'ready' && !ui.button('ksu_sample', 'action').disabled);

  // action.sh 被脚本拒绝（ERR 标记）
  mock.setMode('custom', (opts) => {
    if (opts.script.includes('__LBP_KSU_BEGIN__')) return { uid: 0, code: 0, stdout: SAMPLE_OUT, stderr: '', timedOut: false };
    return { uid: 0, code: 5, stdout: '__LBP_KSU_ERR__模块已禁用或正在等待重启，请重启后再运行 action.sh\n', stderr: '', timedOut: false };
  });
  ui.button('ksu_sample', 'action').click();
  await waitFor('action 被拒绝', () => ui.$('#ksuOutput').classList.contains('is-error') && ui.$('#ksuOutput').textContent.includes('请重启后再运行'));
  check('action.sh 被脚本拒绝：输出区显示原因和退出码 5',
    ui.$('#ksuOutput').textContent === '$ sh action.sh · 示例模块 <b>粗</b>\n模块已禁用或正在等待重启，请重启后再运行 action.sh\n[退出码 5]'
    && ui.$('#ksuStatus').textContent.includes('失败（退出码 5）'));

  // action 时桥接直接抛错
  mock.setMode('throw');
  mute();
  ui.button('ksu_sample', 'action').click();
  await waitFor('action 抛错', () => ui.$('#ksuStatus').textContent.includes('binder 已断开'));
  unmute();
  unmute();
  check('运行 action.sh 时桥接抛错：输出区显示“执行失败：…”，状态错误，toast 失败，按钮恢复',
    ui.$('#ksuOutput').textContent === '$ sh action.sh · 示例模块 <b>粗</b>\n执行失败：binder 已断开'
    && ui.$('#ksuOutput').classList.contains('is-error') && ui.$('#ksuStatus').textContent.includes('运行 action.sh 失败：binder 已断开')
    && ui.toasts().some((t) => t === 'action.sh 执行失败') && !ui.button('ksu_sample', 'action').disabled && !ui.$('#ksuRefresh').disabled);

  // 下次 action 成功：输出区错误样式清除
  mock.setMode('auto');
  ui.button('ksu_sample', 'action').click();
  await waitFor('action 恢复成功', () => ui.toasts().some((t) => t === 'action.sh 执行完成') && ui.$('#ksuBadge').dataset.state === 'ready');
  check('之后 action 成功：输出区错误样式清除、状态恢复为汇总', !ui.$('#ksuOutput').classList.contains('is-error')
    && ui.$('#ksuOutput').textContent === '$ sh action.sh · 示例模块 <b>粗</b>\n处理完成 1 项'
    && !ui.$('#ksuStatus').classList.contains('is-error') && ui.$('#ksuStatus').textContent.includes('共 4 个模块'));
}

console.log('界面：旧版原生插件（没有 openWebUi / 没有 run）');
{
  const mock = makePlugin({ withWebUi: false });
  const ui = mount(mock.plugin);
  ui.fireTab('ksu');
  await waitFor('旧插件读取', () => ui.$('#ksuBadge').dataset.state === 'ready');
  check('旧插件没有 openWebUi：WebUI 按钮禁用并提示更新 APK，其他按钮不受影响',
    ui.button('ksu_sample', 'webui').disabled && ui.button('ksu_sample', 'webui').title === '当前原生插件不支持打开 WebUI，请更新 APK'
    && !ui.button('ksu_sample', 'disable').disabled && !ui.button('ksu_sample', 'action').disabled);
  // 即使绕过 disabled 直接派发点击，也不会调用不存在的 openWebUi
  ui.button('ksu_sample', 'webui').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await sleep(20);
  check('旧插件点 WebUI（绕过禁用）不会抛错也不会改状态', mock.openCalls().length === 0 && ui.$('#ksuBadge').dataset.state === 'ready');

  const old = { status: async () => ({ installed: true }), openWebUi: async () => ({ opened: true }) };
  const ui2 = mount(old);
  ui2.fireTab('ksu');
  await waitFor('没有 run 方法', () => ui2.$('#ksuBadge').dataset.state === 'error');
  check('桥接没有 run 方法：提示当前原生插件不支持执行命令，刷新按钮恢复可点',
    ui2.$('#ksuStatus').textContent.includes('当前版本的原生插件不支持执行命令') && !ui2.$('#ksuRefresh').disabled);
}

console.log('界面：打开面板时已可见（#ksu 地址）与打开 WebUI 失败');
{
  const mock = makePlugin({ withWebUi: true });
  const ui = mount(mock.plugin, { visible: true });
  await waitFor('初始可见时自动读取', () => ui.$('#ksuBadge').dataset.state === 'ready');
  check('初始化时模块面板已经显示：自动读取一次', mock.runs().length === 1 && ui.$('#ksuBadge').textContent === '4 个模块');
  ui.fireTab('ksu');
  await sleep(20);
  check('之后切到“模块”不会因为自动读取过而再读一次', mock.runs().length === 1);

  const failingOpen = makePlugin({ withWebUi: true });
  const ui3 = mount(failingOpen.plugin);
  ui3.fireTab('ksu');
  await waitFor('读取完成', () => ui3.$('#ksuBadge').dataset.state === 'ready');
  failingOpen.plugin.openWebUi = async () => { throw new Error('Activity 启动失败'); };
  mute();
  ui3.button('ksu_sample', 'webui').click();
  await waitFor('WebUI 打开失败', () => ui3.$('#ksuStatus').textContent.includes('Activity 启动失败'));
  unmute();
  check('打开 WebUI 失败：状态显示“打开「…」的 WebUI 失败：…”，toast“打开模块 WebUI 失败”，按钮恢复可点',
    ui3.$('#ksuStatus').textContent === '打开「示例模块 <b>粗</b>」的 WebUI 失败：Activity 启动失败'
    && ui3.$('#ksuStatus').classList.contains('is-error') && ui3.toasts().some((t) => t === '打开模块 WebUI 失败')
    && !ui3.button('ksu_sample', 'webui').disabled && !ui3.$('#ksuRefresh').disabled);
}

/* ---------- 提权面板（按包名自检 / 安装 / 打开）：界面行为 ---------- */

/** 模拟新版原生桥接：checkApps / appStatus / installApp / openApp；methods 可只保留部分方法，模拟旧插件 */
const PKG0 = { ghostlock: 'dev.pd2118.ghostlock', iqoo: 'com.iqoo.escalate', kernelsu: 'me.weishu.kernelsu', shizuku: 'moe.shizuku.privileged.api', stellar: 'roro.stellar.manager' };
function makeEscPlugin({
  apps = { ghostlock: false, iqoo: false, kernelsu: false, shizuku: true, stellar: false }, // 键可以是应用 id 或包名
  versions = { shizuku: '13.5.0' },
  canInstall = true,
  methods = ['checkApps', 'appStatus', 'installApp', 'openApp'],
  handlers = {},
} = {}) {
  const state = { apps: Object.fromEntries(Object.entries(apps).map(([k, v]) => [PKG0[k] || k, v])), versions: Object.fromEntries(Object.entries(versions).map(([k, v]) => [PKG0[k] || k, v])), canInstall: canInstall !== false, canInstallNow: {} };
  const calls = [];
  const rows = () => Object.keys(state.apps).map((pkg) => ({
    packageName: pkg,
    installed: !!state.apps[pkg],
    versionName: state.apps[pkg] ? (state.versions[pkg] || '') : '',
    versionCode: state.apps[pkg] ? 1 : 0,
    canInstall: state.canInstallNow[pkg] !== undefined ? state.canInstallNow[pkg] : state.canInstall,
  }));
  const impl = {
    checkApps: async (args) => {
      calls.push({ kind: 'checkApps', args });
      if (state.hang) return new Promise((resolve) => { state.releaseCheck = resolve; });
      if (state.throwCheck) throw new Error('binder 已断开');
      if (handlers.checkApps) return handlers.checkApps(args);
      return { ok: true, results: rows() };
    },
    appStatus: async (args) => {
      calls.push({ kind: 'appStatus', args });
      const pkg = args && args.packageName;
      return { packageName: pkg, installed: !!state.apps[pkg], versionName: state.versions[pkg] || '', canInstall: state.canInstall };
    },
    installApp: async (args) => {
      calls.push({ kind: 'installApp', args });
      if (handlers.installApp) return handlers.installApp(args);
      return { started: true };
    },
    openApp: async (args) => {
      calls.push({ kind: 'openApp', args });
      if (handlers.openApp) return handlers.openApp(args);
      const rec = rows().find((r) => r.packageName === (args && args.packageName));
      if (!rec || !rec.installed) return { installed: false, opened: false, message: '还没有安装这个应用。' };
      return { installed: true, opened: true };
    },
    ghostlockStatus: async () => {
      calls.push({ kind: 'ghostlockStatus' });
      if (handlers.ghostlockStatus) return handlers.ghostlockStatus();
      return { packageName: GHOSTLOCK_PACKAGE, installed: !!state.apps[GHOSTLOCK_PACKAGE] || !!state.legacyInstalled, versionName: '0.6.1-pd2118', canInstall: canInstall !== false };
    },
    installGhostlock: async () => {
      calls.push({ kind: 'installGhostlock' });
      if (handlers.installGhostlock) return handlers.installGhostlock();
      return { started: true };
    },
    openGhostlock: async () => {
      calls.push({ kind: 'openGhostlock' });
      if (handlers.openGhostlock) return handlers.openGhostlock();
      if (!state.legacyInstalled) return { installed: false, opened: false, message: '还没有安装 Ghostlock。' };
      return { installed: true, opened: true };
    },
  };
  const plugin = { status: async () => ({ installed: true, alive: true, granted: true, uid: 0 }) };
  for (const m of methods) plugin[m] = (...args) => impl[m](...args); // 经过 impl 转发，测试里可以替换 impl.xxx 模拟各种返回
  // 注意：rows 也通过返回对象暴露，方便测试构造 checkApps 的结果
  return {
    plugin, calls, state, impl,
    count: (kind) => calls.filter((c) => c.kind === kind).length,
    last: (kind) => calls.filter((c) => c.kind === kind).pop(),
    runs: () => calls.filter((c) => c.kind === 'run'),
    rows,
  };
}

const escRow = (ui, id) => {
  const btn = ui.$(`#escList button[data-app="${id}"]`);
  return btn ? btn.closest('.esc-app') : null;
};
const escBtn = (ui, action, id) => ui.$(`#escList button[data-esc="${action}"][data-app="${id}"]`);
const rowText = (ui, id) => { const r = escRow(ui, id); return r ? r.textContent : ''; };
const rowBadge = (ui, id) => { const r = escRow(ui, id); const b = r ? r.querySelector('.esc-app-badge') : null; return b ? b.textContent : ''; };

console.log('界面：提权面板在普通网页（没有原生桥接）');
{
  const ui = mount(null);
  check('没有桥接：徽标“网页不可用”/web，自检按钮禁用并带 title 说明，状态为网页版提示',
    ui.$('#escBadge').textContent === '网页不可用' && ui.$('#escBadge').dataset.state === 'web'
    && ui.$('#escCheck').disabled && ui.$('#escCheck').title.includes('网页版') && ui.$('#escStatus').textContent === ESC_WEB_TEXT);
  check('没有桥接：5 行应用都是“网页不可用”/web，行内所有按钮禁用并带“网页版”title',
    ui.$$('#escList .esc-app').length === 5
    && ESC_APPS.every((a) => rowBadge(ui, a.id) === '网页不可用' && escRow(ui, a.id).querySelector('.esc-app-badge').dataset.state === 'web'
      && Array.from(escRow(ui, a.id).querySelectorAll('button')).length > 0
      && Array.from(escRow(ui, a.id).querySelectorAll('button')).every((b) => b.disabled && b.title.includes('网页版'))));
  escBtn(ui, 'install', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  escBtn(ui, 'open', 'shizuku').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  ui.$('#escCheck').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await sleep(15);
  check('没有桥接：按钮即使被强行点击也不弹 toast、状态不变', ui.toasts().length === 0 && ui.$('#escStatus').textContent === ESC_WEB_TEXT);
  check('没有桥接：KSU 模块卡片仍是“网页不可用”', ui.$('#ksuBadge').textContent === '网页不可用' && ui.$('#ksuRefresh').disabled);
}

console.log('界面：新版插件按包名自检、安装、打开');
{
  const mock = makeEscPlugin();
  const ui = mount(mock.plugin);
  await waitFor('首次自检完成', () => ui.$('#escBadge').textContent === '已自检');
  check('启动后自动自检一次：checkApps 只调用 1 次，packages 正好是 5 个包名，不调用 appStatus / root',
    mock.count('checkApps') === 1 && JSON.stringify(mock.last('checkApps').args.packages) === JSON.stringify(ESC_APPS.map((a) => a.packageName))
    && mock.count('appStatus') === 0 && mock.runs().length === 0);
  check('自检完成：徽标“已自检”/ready，状态写明 5 个里已安装 1 个，不报错',
    ui.$('#escBadge').dataset.state === 'ready' && ui.$('#escStatus').textContent === '自检完成：5 个应用里已安装 1 个（按包名检测，不弹 root 授权框）。'
    && !ui.$('#escStatus').classList.contains('is-error'));
  check('Shizuku 行：已安装/ready，显示版本 13.5.0，没有安装按钮（仅检测），打开按钮可用',
    rowBadge(ui, 'shizuku') === '已安装' && escRow(ui, 'shizuku').dataset.state === 'installed' && rowText(ui, 'shizuku').includes('13.5.0')
    && !escBtn(ui, 'install', 'shizuku') && !escBtn(ui, 'open', 'shizuku').disabled);
  check('内置 3 个应用（Ghostlock / iQOO 提权工具 / KernelSU）未安装：徽标“未安装”/empty，有“安装”按钮，“打开”按钮禁用并带 title',
    ['ghostlock', 'iqoo', 'kernelsu'].every((id) => rowBadge(ui, id) === '未安装' && escRow(ui, id).dataset.state === 'missing'
      && escBtn(ui, 'install', id) && !escBtn(ui, 'install', id).disabled
      && escBtn(ui, 'open', id).disabled && escBtn(ui, 'open', id).title.length > 0));
  check('Ghostlock 行显示包名与“内置 0.6.1-pd2118”，iQOO 行标明只适用于 iQOO Neo6 SE，KernelSU 行显示 v3.3.1',
    rowText(ui, 'ghostlock').includes('dev.pd2118.ghostlock') && rowText(ui, 'ghostlock').includes('内置 0.6.1-pd2118')
    && rowText(ui, 'iqoo').includes('com.iqoo.escalate') && rowText(ui, 'iqoo').includes('iQOO Neo6 SE')
    && rowText(ui, 'kernelsu').includes('me.weishu.kernelsu') && rowText(ui, 'kernelsu').includes('v3.3.1'));
  check('Stellar 行未安装：提示没有内置安装包、请自行安装', rowBadge(ui, 'stellar') === '未安装' && rowText(ui, 'stellar').includes('没有内置安装包') && !escBtn(ui, 'install', 'stellar'));

  // 安装 Ghostlock → 显示“已调起系统安装器” → 返回蓝皮本（focus）后自动检测到已安装
  escBtn(ui, 'install', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('Ghostlock 安装器已调起', () => mock.count('installApp') === 1 && rowText(ui, 'ghostlock').includes('系统安装器'));
  check('点 Ghostlock“安装”：调用 installApp({app:"ghostlock"})，行内显示 ESC_INSTALL_TEXT，徽标仍是“未安装”，不报错',
    JSON.stringify(mock.last('installApp').args) === JSON.stringify({ app: 'ghostlock' })
    && rowText(ui, 'ghostlock').includes(ESC_INSTALL_TEXT) && rowBadge(ui, 'ghostlock') === '未安装'
    && !escRow(ui, 'ghostlock').querySelector('.is-error') && !escBtn(ui, 'install', 'ghostlock').disabled);
  check('点 Ghostlock“安装”：没有误用 root 或旧接口（installGhostlock / run 均为 0 次）', mock.count('installGhostlock') === 0 && mock.runs().length === 0);

  mock.state.apps['dev.pd2118.ghostlock'] = true;
  mock.state.versions['dev.pd2118.ghostlock'] = '0.6.1-pd2118';
  const before = mock.count('checkApps');
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('返回后自动检测到已安装', () => rowBadge(ui, 'ghostlock') === '已安装');
  check('系统安装器装好返回（focus）：静默重新自检（checkApps 次数 +1），Ghostlock 行变为已安装/ready、显示版本、打开可用、安装变“重新安装”',
    mock.count('checkApps') === before + 1 && escRow(ui, 'ghostlock').dataset.state === 'installed'
    && rowText(ui, 'ghostlock').includes('0.6.1-pd2118') && !escBtn(ui, 'open', 'ghostlock').disabled
    && escBtn(ui, 'install', 'ghostlock').textContent === '重新安装');

  // 打开 Ghostlock
  escBtn(ui, 'open', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('Ghostlock 已打开', () => mock.count('openApp') === 1 && rowText(ui, 'ghostlock').includes('已打开'));
  check('点 Ghostlock“打开”：调用 openApp({packageName:"dev.pd2118.ghostlock"})，行内显示“已打开”提示',
    JSON.stringify(mock.last('openApp').args) === JSON.stringify({ packageName: 'dev.pd2118.ghostlock' })
    && rowText(ui, 'ghostlock').includes('已打开 Ghostlock') && !escRow(ui, 'ghostlock').querySelector('.is-error'));

  // iQOO 提权工具安装传的 app 是 iqoo
  escBtn(ui, 'install', 'iqoo').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('iQOO 安装器已调起', () => mock.count('installApp') === 2 && rowText(ui, 'iqoo').includes('系统安装器'));
  check('点 iQOO 提权工具“安装”：调用 installApp({app:"iqoo"})，行内提醒只适用于 iQOO Neo6 SE 不丢',
    JSON.stringify(mock.last('installApp').args) === JSON.stringify({ app: 'iqoo' }) && rowText(ui, 'iqoo').includes('iQOO Neo6 SE'));
}

console.log('界面：未知应用权限、安装 / 打开失败、自检失败');
{
  const mock = makeEscPlugin();
  mock.impl.installApp = async (args) => {
    mock.calls.push({ kind: 'installApp', args });
    if (mock.state.perm === 'ask') return { started: false, needsPermission: true, message: '自定义权限提示' };
    if (mock.state.perm === 'deny') return { ok: false, message: '安装器启动失败' };
    if (mock.state.perm === 'throw') throw new Error('Activity 不存在');
    return { started: true };
  };
  mock.impl.openApp = async (args) => {
    mock.calls.push({ kind: 'openApp', args });
    if (mock.state.open === 'notInstalled') return { installed: true, opened: false, message: '应用被停用' };
    if (mock.state.open === 'throw') throw new Error('启动失败');
    return { installed: true, opened: true };
  };
  const ui = mount(mock.plugin);
  await waitFor('首次自检完成', () => ui.$('#escBadge').textContent === '已自检');

  // 必须先手动打开一次，按钮初始禁用时模拟“已允许安装”前的状态
  mock.state.perm = 'ask';
  escBtn(ui, 'install', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('权限提示出现', () => rowText(ui, 'ghostlock').includes('自定义权限提示'));
  check('needsPermission：行内显示插件给的 message，toast“请先允许蓝皮本安装未知应用”，仍可再点安装',
    ui.toasts().some((t) => t.includes('请先允许蓝皮本安装未知应用')) && !escBtn(ui, 'install', 'ghostlock').disabled);

  // 从设置页返回：这次 checkApps 说 canInstall=false
  mock.state.canInstallNow['dev.pd2118.ghostlock'] = false;
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('返回后行内提示还没允许', () => rowText(ui, 'ghostlock').includes('还没有允许蓝皮本安装未知应用'));
  check('从设置页返回且仍未允许：Ghostlock 行提示“还没有允许蓝皮本安装未知应用”，带设置页引导',
    rowText(ui, 'ghostlock').includes('设置页') && rowBadge(ui, 'ghostlock') === '未安装');
  mock.state.canInstallNow['dev.pd2118.ghostlock'] = true;
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('恢复可安装', () => !escBtn(ui, 'install', 'ghostlock').disabled);

  mock.state.perm = 'deny';
  escBtn(ui, 'install', 'iqoo').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('安装失败提示', () => rowText(ui, 'iqoo').includes('安装器启动失败'));
  check('installApp 返回 ok:false：行内显示“安装iQOO 提权工具失败：安装器启动失败”并标 is-error，toast 提到 iQOO 提权工具和失败，按钮恢复可用',
    rowText(ui, 'iqoo').includes('安装iQOO 提权工具失败：安装器启动失败')
    && escRow(ui, 'iqoo').querySelector('.esc-app-state.is-error') && ui.toasts().some((t) => t.includes('iQOO 提权工具') && t.includes('失败'))
    && !escBtn(ui, 'install', 'iqoo').disabled && rowBadge(ui, 'iqoo') === '未安装');

  mock.state.perm = 'throw';
  escBtn(ui, 'install', 'kernelsu').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('安装抛错提示', () => rowText(ui, 'kernelsu').includes('Activity 不存在'));
  check('installApp 抛错：行内显示“安装KernelSU失败：Activity 不存在”并标 is-error，toast“调起系统安装器失败”，徽标仍“未安装”',
    rowText(ui, 'kernelsu').includes('安装KernelSU失败：Activity 不存在') && escRow(ui, 'kernelsu').dataset.state === 'missing'
    && escRow(ui, 'kernelsu').querySelector('.esc-app-state.is-error') && ui.toasts().some((t) => t === '调起系统安装器失败'));

  // 打开失败：opened:false 且带 message → 行回到未安装
  mock.state.apps['com.iqoo.escalate'] = true;
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('iQOO 行变为已安装', () => rowBadge(ui, 'iqoo') === '已安装');
  mock.state.open = 'notInstalled';
  escBtn(ui, 'open', 'iqoo').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('打开失败提示', () => rowText(ui, 'iqoo').includes('应用被停用'));
  check('openApp 返回 opened:false + message：行内显示 message 并标 is-error，徽标回到“未安装”，toast“没有检测到 iQOO 提权工具”',
    rowBadge(ui, 'iqoo') === '未安装' && escRow(ui, 'iqoo').querySelector('.esc-app-state.is-error')
    && ui.toasts().some((t) => t === '没有检测到 iQOO 提权工具'));

  mock.state.apps['com.iqoo.escalate'] = true;
  mock.state.open = 'throw';
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('iQOO 行恢复已安装', () => rowBadge(ui, 'iqoo') === '已安装');
  escBtn(ui, 'open', 'iqoo').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('打开抛错提示', () => rowText(ui, 'iqoo').includes('启动失败'));
  check('openApp 抛错：行内显示“打开iQOO 提权工具失败：启动失败”，toast“打开 iQOO 提权工具 失败”',
    rowText(ui, 'iqoo').includes('打开iQOO 提权工具失败：启动失败') && ui.toasts().some((t) => t.includes('打开') && t.includes('iQOO 提权工具') && t.includes('失败')));

  // 自检失败：ok:false 与抛错
  mock.impl.checkApps = async () => { mock.calls.push({ kind: 'checkApps' }); return { ok: false, message: '包管理器不可用' }; };
  ui.$('#escCheck').click();
  await waitFor('自检失败（ok:false）', () => ui.$('#escBadge').textContent === '自检失败');
  check('checkApps 返回 ok:false：徽标“自检失败”/error，状态“自检失败：包管理器不可用”并标 is-error',
    ui.$('#escBadge').dataset.state === 'error' && ui.$('#escStatus').textContent === '自检失败：包管理器不可用'
    && ui.$('#escStatus').classList.contains('is-error') && !ui.$('#escCheck').disabled);
  mock.impl.checkApps = async () => { mock.calls.push({ kind: 'checkApps' }); throw new Error('binder 已断开'); };
  ui.$('#escCheck').click();
  await waitFor('自检失败（抛错）', () => ui.$('#escStatus').textContent.includes('binder 已断开'));
  check('checkApps 抛错：状态“自检失败：binder 已断开”，仍可再点自检', ui.$('#escStatus').textContent === '自检失败：binder 已断开' && !ui.$('#escCheck').disabled);
}

console.log('界面：自检进行中与静默刷新竞态');
{
  const mock = makeEscPlugin();
  const ui = mount(mock.plugin);
  await waitFor('首次自检完成', () => ui.$('#escBadge').textContent === '已自检');

  // 手动点自检，让 checkApps 挂起
  mock.state.hang = true;
  ui.$('#escCheck').click();
  await waitFor('自检挂起', () => ui.$('#escBadge').textContent === '检测中…');
  check('自检进行中：徽标“检测中…”/loading，状态“正在按包名自检已安装的应用…”，自检和 5 行里的所有按钮都禁用（data-busy=true）',
    ui.$('#escBadge').dataset.state === 'loading' && ui.$('#escStatus').textContent === '正在按包名自检已安装的应用…'
    && ui.$('#escCheck').disabled && ui.$$('#escList .esc-app').length === 5
    && ui.$$('#escList .esc-app').every((r) => r.dataset.busy === 'true' && Array.from(r.querySelectorAll('button')).every((b) => b.disabled)));
  escBtn(ui, 'install', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  escBtn(ui, 'open', 'shizuku').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await sleep(15);
  check('自检进行中：强行点击安装 / 打开按钮不会调用 installApp / openApp', mock.count('installApp') === 0 && mock.count('openApp') === 0);

  // 迟到的结果里 ghostlock 已装（比如在系统安装器里装好了）
  mock.state.apps['dev.pd2118.ghostlock'] = true;
  mock.state.versions['dev.pd2118.ghostlock'] = '0.6.1-pd2118';
  mock.state.hang = false;
  mock.state.releaseCheck({ ok: true, results: mock.rows() });
  await waitFor('挂起的自检返回', () => ui.$('#escBadge').textContent === '已自检');
  check('挂起的自检返回后按最新结果刷新：按钮解除禁用，Ghostlock 显示已安装', !ui.$('#escCheck').disabled && rowBadge(ui, 'ghostlock') === '已安装' && !escBtn(ui, 'open', 'ghostlock').disabled);

  // 静默刷新：切到“模块”分区 / focus 触发，不显示“检测中…”
  const before = mock.count('checkApps');
  ui.fireTab('ksu');
  await waitFor('分区切换触发静默自检', () => mock.count('checkApps') === before + 1);
  await waitFor('静默自检完成', () => ui.$('#escBadge').textContent === '已自检');
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('focus 触发静默自检', () => mock.count('checkApps') === before + 2);
  await waitFor('focus 自检完成', () => ui.$('#escBadge').textContent === '已自检');
  check('focus / 切到“模块”分区各静默自检一次，徽标始终是“已自检”（不闪“检测中…”），不弹 toast', ui.$('#escBadge').textContent === '已自检' && ui.toasts().length === 0);
}

console.log('界面：旧版插件兼容（只有 Ghostlock 三方法 / 1.0.2 更旧的插件）');
{
  // 旧版：只有 ghostlockStatus / installGhostlock / openGhostlock
  const mock = makeEscPlugin({ methods: ['ghostlockStatus', 'installGhostlock', 'openGhostlock'] });
  const ui = mount(mock.plugin);
  await waitFor('旧版插件检测完成', () => ui.$('#escBadge').textContent === '已自检');
  check('旧版插件：调用一次 ghostlockStatus，状态写“已检测 1 个应用”和“只能检测其中一部分”，不调用 checkApps',
    mock.count('ghostlockStatus') === 1 && mock.count('checkApps') === 0
    && ui.$('#escStatus').textContent.includes('已检测 1 个应用') && ui.$('#escStatus').textContent.includes('只能检测其中一部分'));
  check('旧版插件：Ghostlock 行正常显示未安装；其余 4 行徽标“插件不支持”，没有安装按钮、打开禁用',
    rowBadge(ui, 'ghostlock') === '未安装' && escBtn(ui, 'install', 'ghostlock')
    && ['iqoo', 'kernelsu', 'shizuku', 'stellar'].every((id) => rowBadge(ui, id) === '插件不支持' && !escBtn(ui, 'install', id) && escBtn(ui, 'open', id).disabled));
  escBtn(ui, 'install', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('旧版安装调起', () => mock.count('installGhostlock') === 1);
  check('旧版插件点 Ghostlock“安装”：走 installGhostlock() 且不调用 installApp', mock.count('installGhostlock') === 1 && mock.count('installApp') === 0);
  mock.state.legacyInstalled = true;
  ui.win.dispatchEvent(new ui.win.Event('focus'));
  await waitFor('旧版返回后检测到已安装', () => rowBadge(ui, 'ghostlock') === '已安装');
  escBtn(ui, 'open', 'ghostlock').dispatchEvent(new ui.win.MouseEvent('click', { bubbles: true }));
  await waitFor('旧版打开调起', () => mock.count('openGhostlock') === 1);
  check('旧版插件点 Ghostlock“打开”：走 openGhostlock() 且不调用 openApp', mock.count('openGhostlock') === 1 && mock.count('openApp') === 0 && rowText(ui, 'ghostlock').includes('已打开'));
}

{
  // 1.0.2 的插件：只有 status / run / openWebUi
  const old = makePlugin({});
  const ui = mount(old.plugin);
  await sleep(20);
  check('1.0.2 旧插件：徽标“插件不支持”/idle，状态为 ESC_UNSUPPORTED_TEXT，自检按钮禁用，5 行都是“插件不支持”且按钮全禁用',
    ui.$('#escBadge').textContent === '插件不支持' && ui.$('#escBadge').dataset.state === 'idle' && ui.$('#escStatus').textContent === ESC_UNSUPPORTED_TEXT
    && ui.$('#escCheck').disabled && ui.$$('#escList .esc-app').length === 5
    && ESC_APPS.every((a) => rowBadge(ui, a.id) === '插件不支持' && Array.from(escRow(ui, a.id).querySelectorAll('button')).every((b) => b.disabled)));
  check('1.0.2 旧插件：没有调用任何插件方法', old.calls.length === 0);
  check('1.0.2 旧插件：KSU 模块卡片仍可正常刷新（提权面板不拖累它）', !ui.$('#ksuRefresh').disabled);
}

console.log('界面：提权面板单独初始化（没有 KSU 列表控件时也能工作）');
{
  const dom = new JSDOM(`<!doctype html><html><body>
    <span id="escBadge" data-state="idle">未检测</span>
    <p id="escStatus"></p>
    <button id="escCheck" type="button"><span>自检</span></button>
    <div id="escList"></div>
    <div id="toasts"></div>
  </body></html>`, { url: 'https://localhost/', virtualConsole: vc });
  const mock = makeEscPlugin();
  dom.window.Capacitor = { Plugins: { ShizukuBridge: mock.plugin } };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  let threw = false;
  try { initKsu(); } catch (_) { threw = true; }
  await waitFor('单独初始化自检完成', () => dom.window.document.querySelector('#escBadge').textContent === '已自检');
  const d = dom.window.document;
  check('只有提权面板控件时：initKsu 不抛错，提权面板完成自检并渲染 5 行、Shizuku 打开可用',
    !threw && d.querySelectorAll('#escList .esc-app').length === 5
    && d.querySelector('#escStatus').textContent.includes('5 个应用里已安装 1 个')
    && !d.querySelector('#escList button[data-esc="open"][data-app="shizuku"]').disabled);
  globalThis.window = prevWindow;
  globalThis.document = prevDocument;
}

console.log('界面：没有列表控件时 initKsu 直接返回');
{
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  let threw = false;
  try { initKsu(); } catch (_) { threw = true; }
  check('页面上没有模块分区元素时 initKsu 不抛错', !threw);
}

globalThis.window = prevWindow;
globalThis.document = prevDocument;

check('测试过程没有脚本报错', problems.length === 0);
if (problems.length) realConsoleError(problems);

realConsoleError(failed ? `\nKSU 模块分区测试失败：${failed} 项` : '\nKSU 模块分区测试全部通过');
process.exit(failed ? 1 : 0);
