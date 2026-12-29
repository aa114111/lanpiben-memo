// “防格机守护”测试：模块文件同步、root 脚本生成与真实 sh 执行、状态解析、界面行为（模拟原生桥接）。
// 注意：这里测的是网页端逻辑和模块脚本文本，真机上 KernelSU / APatch 加载模块、拦截 / 隔离的实际效果无法在云端验证。
// 运行：node scripts/test-fanggeji.mjs
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, renameSync, statSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(ROOT, 'android-native', 'fanggeji');

let failed = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}`); failed++; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(label, fn, timeout = 3000) {
  const start = Date.now();
  for (;;) {
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`);
    await sleep(10);
  }
}
const sh = (script) => execFileSync('sh', ['-c', script], { encoding: 'utf8' });

const fg = await import(pathToFileURL(join(ROOT, 'js', 'fanggeji.js')).href);
const files = await import(pathToFileURL(join(ROOT, 'js', 'fanggeji-files.js')).href);
const builder = await import(pathToFileURL(join(ROOT, 'scripts', 'build-fanggeji.mjs')).href);

const {
  FANGGEJI_ID, FANGGEJI_DIR, FANGGEJI_UPDATE_DIR, FANGGEJI_WEB_TEXT, FANGGEJI_NO_ADB_TEXT,
  toBase64, buildInstallScript, buildRemoveScript, buildStatusScript,
  parseFanggejiStatus, parseFanggejiInstall, buildFanggejiView, initFanggeji,
} = fg;

console.log('模块源文件与 js/fanggeji-files.js 同步');
{
  const prop = readFileSync(join(SRC_DIR, 'module.prop'), 'utf8');
  const svc = readFileSync(join(SRC_DIR, 'service.sh'), 'utf8');
  check('module.prop：id=fanggeji、version=v1.1.0、versionCode=2、name 含“防格机”、description 提到写块设备与临时可执行文件',
    /^id=fanggeji$/m.test(prop) && /^version=v1\.1\.0$/m.test(prop) && /^versionCode=2$/m.test(prop) && /^name=.*防格机/m.test(prop)
    && /^description=.*\/dev\/block/m.test(prop) && /^description=.*gztmp/m.test(prop));
  check('js/fanggeji-files.js 与 scripts/build-fanggeji.mjs 重新生成的结果一致（改了服务端脚本要重跑 build:fanggeji）',
    readFileSync(join(ROOT, 'js', 'fanggeji-files.js'), 'utf8') === builder.renderFanggejiFilesJs(SRC_DIR));
  check('FANGGEJI_VERSION 与 module.prop 一致；文件表含 module.prop(0644) 和 service.sh(0755)',
    files.FANGGEJI_VERSION === 'v1.1.0' && files.FANGGEJI_FILES.length === 2
    && files.FANGGEJI_FILES.find((f) => f.path === 'module.prop')?.mode === '0644'
    && files.FANGGEJI_FILES.find((f) => f.path === 'service.sh')?.mode === '0755'
    && files.FANGGEJI_FILES.find((f) => f.path === 'module.prop')?.content === prop
    && files.FANGGEJI_FILES.find((f) => f.path === 'service.sh')?.content === svc);
  check('service.sh 通过 sh -n 语法检查', (() => { try { execFileSync('sh', ['-n', join(SRC_DIR, 'service.sh')]); return true; } catch (_) { return false; } })());
  check('常量：模块 id / 目录正确', FANGGEJI_ID === 'fanggeji' && FANGGEJI_DIR === '/data/adb/modules/fanggeji'
    && FANGGEJI_UPDATE_DIR === '/data/adb/modules_update/fanggeji');
}

console.log('toBase64 与脚本生成');
{
  check('toBase64：UTF-8 中文编码后解出来与原文字节一致', Buffer.from(toBase64('防格机 /data/adb\n'), 'base64').toString('utf8') === '防格机 /data/adb\n');
  const ins = buildInstallScript();
  check('安装脚本：写到 modules_update/fanggeji、逐文件 base64 解码与 chmod、清 disable/remove、检查 /data/adb、带 DONE 标记',
    ins.includes('DIR=/data/adb/modules_update/fanggeji') && ins.includes('if [ ! -d /data/adb ]')
    && ins.includes(`base64 -d > "$DIR/service.sh" <<'LBP_FG_EOF'`) && ins.includes('chmod 0755 "$DIR/service.sh"')
    && ins.includes('chmod 0644 "$DIR/module.prop"') && ins.includes('rm -f "$DIR/disable" "$DIR/remove"')
    && ins.includes(toBase64(files.FANGGEJI_FILES.find((f) => f.path === 'service.sh').content))
    && ins.includes(toBase64(files.FANGGEJI_FILES.find((f) => f.path === 'module.prop').content))
    && ins.includes('__LBP_FG_DONE__=1') && ins.includes('__LBP_FG_ERR__='));
  check('安装脚本：带了 service.sh 与 module.prop 的 base64 内容，且不会直接覆盖已安装目录里的模块文件（只写 modules_update 和 update 标记）',
    !ins.includes('> "/data/adb/modules/fanggeji/module.prop"') && !ins.includes('> "/data/adb/modules/fanggeji/service.sh"')
    && ins.includes(': > "/data/adb/modules/fanggeji/update"'));
  check('安装脚本通过 sh -n', (() => { try { execFileSync('sh', ['-n'], { input: ins }); return true; } catch (_) { return false; } })());
  const rm = buildRemoveScript();
  check('卸载脚本：删除已安装与待安装两个目录并输出 REMOVED 标记',
    rm.includes('rm -rf "/data/adb/modules/fanggeji" "/data/adb/modules_update/fanggeji"') && rm.includes('__LBP_FG_REMOVED__=1'));
  const st = buildStatusScript();
  check('状态脚本：输出 ADB/INSTALLED/PENDING/DISABLED/REMOVE/VERSION/RUNNING 标记和日志块',
    ['__LBP_FG_ADB__', '__LBP_FG_INSTALLED__', '__LBP_FG_PENDING__', '__LBP_FG_DISABLED__', '__LBP_FG_REMOVE__', '__LBP_FG_VERSION__', '__LBP_FG_RUNNING__',
      '__LBP_FG_LOG_BEGIN__', '__LBP_FG_LOG_END__', '__LBP_FG_QUARANTINE_BEGIN__', '__LBP_FG_QUARANTINE_END__'].every((k) => st.includes(k)));
}

console.log('真实 sh：安装 → 检测 → 启用 → 停用 → 标记删除 → 卸载（把 /data/adb 换成临时目录）');
{
  const tmp = mkdtempSync(join(tmpdir(), 'lbp-fg-'));
  const adb = join(tmp, 'adb');
  mkdirSync(adb);
  const sub = (s) => s.replaceAll('/data/adb', adb);
  const installedDir = join(adb, 'modules', 'fanggeji');
  const updateDir = join(adb, 'modules_update', 'fanggeji');
  try {
    const out1 = sh(sub(buildInstallScript()));
    const p1 = parseFanggejiInstall(out1);
    check('安装脚本输出 DONE=1、无 ERR；两个文件写入 modules_update 且内容与源一致',
      p1.done && p1.error === '' && existsSync(join(updateDir, 'module.prop')) && existsSync(join(updateDir, 'service.sh'))
      && readFileSync(join(updateDir, 'service.sh'), 'utf8') === files.FANGGEJI_FILES.find((f) => f.path === 'service.sh').content
      && readFileSync(join(updateDir, 'module.prop'), 'utf8') === files.FANGGEJI_FILES.find((f) => f.path === 'module.prop').content);
    check('service.sh 权限 0755，module.prop 权限 0644',
      (statSync(join(updateDir, 'service.sh')).mode & 0o777) === 0o755 && (statSync(join(updateDir, 'module.prop')).mode & 0o777) === 0o644);

    const s1 = parseFanggejiStatus(sh(sub(buildStatusScript())));
    check('刚写入（还在 modules_update）：adb=true、pending=true、installed=false、version=v1.1.0',
      s1.adb && s1.pending && !s1.installed && s1.version === 'v1.1.0');
    const v1 = buildFanggejiView(s1, { hasBridge: true });
    check('对应视图：徽标“待重启生效”，说明写着重启后生效，可重装 / 可卸载',
      v1.badge === '待重启生效' && v1.status.includes('重启手机后生效') && v1.status.includes('重启前') && v1.canInstall && v1.canRemove);

    // 模拟重启后被 KSU 接管：modules_update → modules
    mkdirSync(join(adb, 'modules'), { recursive: true });
    renameSync(updateDir, installedDir);
    writeFileSync(join(adb, 'fanggeji', 'guard.log', 'x'), ''); // 占位确认父目录不存在时不报错
  } catch (_) { /* 下面会补建目录 */ }
  rmSync(join(adb, 'fanggeji'), { recursive: true, force: true });

  const s2 = parseFanggejiStatus(sh(sub(buildStatusScript())));
  check('接管后：installed=true、pending=false、running=false；日志为空数组',
    s2.adb && s2.installed && !s2.pending && !s2.running && Array.isArray(s2.log) && s2.log.length === 0);
  const v2 = buildFanggejiView(s2, { hasBridge: true });
  check('对应视图：徽标“未运行”，提示稍后再检测或重装后重启', v2.badge === '未运行' && v2.badgeState === 'empty' && v2.status.includes('没检测到守护进程') && v2.canRemove);

  mkdirSync(join(adb, 'fanggeji'), { recursive: true });
  writeFileSync(join(adb, 'fanggeji', 'guard.log'), 'line-a\nline-b\n');
  writeFileSync(join(adb, 'fanggeji', 'quarantine.log'), 'q-1\n');
  writeFileSync(join(installedDir, 'disable'), '');
  const s3 = parseFanggejiStatus(sh(sub(buildStatusScript())));
  check('有 disable 文件：disabled=true；guard.log / quarantine.log 最后几行被读出来（按顺序）',
    s3.disabled && s3.log.join('|') === 'line-a|line-b' && s3.quarantine.join('|') === 'q-1');
  const v3 = buildFanggejiView(s3, { hasBridge: true });
  check('对应视图：徽标“已停用”，提示 disable 文件，可重装启用', v3.badge === '已停用' && v3.status.includes('disable') && v3.canInstall);
  check('service.sh 读取并输出过日志块（LOG_BEGIN 在 LOG_END 之前，QUARANTINE 块在日志块之后）', (() => {
    const raw = sh(sub(buildStatusScript()));
    return raw.indexOf('__LBP_FG_LOG_BEGIN__') < raw.indexOf('line-a') && raw.indexOf('line-b') < raw.indexOf('__LBP_FG_LOG_END__')
      && raw.indexOf('__LBP_FG_QUARANTINE_BEGIN__') < raw.indexOf('q-1');
  })());

  rmSync(join(installedDir, 'disable'));
  writeFileSync(join(installedDir, 'remove'), '');
  const s4 = parseFanggejiStatus(sh(sub(buildStatusScript())));
  check('有 remove 文件：remove=true，视图徽标“待删除”', s4.remove && buildFanggejiView(s4, { hasBridge: true }).badge === '待删除');

  // 重装脚本：会清掉 disable/remove，并在已安装目录里写 update 标记
  const out2 = parseFanggejiInstall(sh(sub(buildInstallScript())));
  check('已安装时再装（更新）：DONE=1，modules_update 里有新文件、旧模块被标 update、disable 不在新目录里',
    out2.done && existsSync(join(updateDir, 'service.sh')) && existsSync(join(installedDir, 'update')) && !existsSync(join(updateDir, 'disable')));
  const out3 = sh(sub(buildRemoveScript()));
  check('卸载脚本：两个目录都被删掉并输出 REMOVED=1', out3.includes('__LBP_FG_REMOVED__=1') && !existsSync(installedDir) && !existsSync(updateDir));
  const s5 = parseFanggejiStatus(sh(sub(buildStatusScript())));
  check('卸载后：installed=false、pending=false、adb 仍为 true；视图为“未安装”且不能卸载', !s5.installed && !s5.pending && s5.adb
    && buildFanggejiView(s5, { hasBridge: true }).badge === '未安装' && !buildFanggejiView(s5, { hasBridge: true }).canRemove);
  rmSync(tmp, { recursive: true, force: true });
}

console.log('没有 /data/adb 时的脚本输出与解析');
{
  const tmp = mkdtempSync(join(tmpdir(), 'lbp-fg-noadb-'));
  const out = parseFanggejiInstall(sh(buildInstallScript().replaceAll('/data/adb', join(tmp, 'nope'))));
  check('没有 /data/adb：DONE=0 且带 ERR 说明，不建目录', !out.done && out.error.includes('KernelSU 或 APatch') && !existsSync(join(tmp, 'nope')));
  const st = parseFanggejiStatus(sh(buildStatusScript().replaceAll('/data/adb', join(tmp, 'nope'))));
  const v = buildFanggejiView(st, { hasBridge: true });
  check('视图：徽标“未发现 KSU”，提示先装 KernelSU / APatch，不能安装不能卸载但仍可检测', v.badge === '未发现 KSU' && v.status === FANGGEJI_NO_ADB_TEXT && !v.canInstall && !v.canRemove && v.canCheck);
  rmSync(tmp, { recursive: true, force: true });
}

console.log('parseFanggejiInstall 与 buildFanggejiView 的其他分支');
{
  check('parseFanggejiInstall：空输出 / 乱码 → done=false；只有 ERR → 返回错误文字',
    !parseFanggejiInstall('').done && !parseFanggejiInstall(null).done && parseFanggejiInstall('__LBP_FG_ERR__=磁盘满\n__LBP_FG_DONE__=0\n').error === '磁盘满');
  const running = { adb: true, installed: true, running: true, version: 'v1.1.0', log: [], quarantine: [] };
  const v = buildFanggejiView(running, { hasBridge: true });
  check('已安装且运行中：徽标“已安装”/ready，说明每 1 秒 / 每 2 秒检查、日志路径', v.badge === '已安装' && v.badgeState === 'ready' && v.status.includes('每 1 秒') && v.status.includes('每 2 秒') && v.status.includes('/data/adb/fanggeji/guard.log'));
  const pendingUpd = buildFanggejiView({ adb: true, installed: true, pending: true, version: 'v1.1.0' }, { hasBridge: true });
  check('已安装后再更新（pending+installed）：徽标“待重启生效”，说明写“更新完成”', pendingUpd.badge === '待重启生效' && pendingUpd.status.includes('更新完成') && pendingUpd.installed);
  const web = buildFanggejiView(running, { hasBridge: false });
  check('没有原生桥接：徽标“网页不可用”/web，状态为网页提示，不能检测 / 安装 / 卸载',
    web.badge === '网页不可用' && web.badgeState === 'web' && web.status === FANGGEJI_WEB_TEXT && !web.canCheck && !web.canInstall && !web.canRemove);
  check('buildFanggejiView：异常输入不抛错', buildFanggejiView(null, { hasBridge: true }).badge === '未发现 KSU' && buildFanggejiView('x', {}).badge === '未发现 KSU');
  const notInst = buildFanggejiView({ adb: true, installed: false, pending: false }, { hasBridge: true });
  check('未安装：可安装、可检测、不能卸载，提示会弹 su 授权框', notInst.badge === '未安装' && notInst.canInstall && notInst.canCheck && !notInst.canRemove && notInst.status.includes('su 授权框'));
}

console.log('service.sh：危险命令判定（提取函数交给本地 sh 执行）');
{
  const src = readFileSync(join(SRC_DIR, 'service.sh'), 'utf8');
  const funcs = src.split('\n').reduce((acc, line) => {
    if (/^[A-Za-z_][A-Za-z0-9_]*\(\)/.test(line)) acc.inFn = true;
    if (acc.inFn) acc.lines.push(line);
    if (acc.inFn && line === '}') acc.inFn = false;
    return acc;
  }, { inFn: false, lines: [] }).lines.join('\n');
  const isDanger = (cmd) => {
    const out = sh(`${funcs}\nif fg_is_danger_cmd ${JSON.stringify(cmd)}; then echo __D__; else echo __S__; fi`);
    return out.trim().split('\n').pop() === '__D__';
  };
  const dangers = ['rm -rf /', 'rm -rf /*', 'rm -rf /data', 'rm -rf /data/*', 'rm -rf /data/adb', 'rm -rf /data/adb/*', 'rm -rf /system', 'rm -rf /sdcard/*',
    'su -c "rm -rf /data"', 'su -c rm -rf /', 'sh -c "rm -fr /data"',
    'dd if=/dev/zero of=/dev/block/by-name/boot', 'echo x > /dev/block/sda1', 'mkfs.ext4 /dev/block/sda1', 'fastboot erase userdata', 'fastboot format data', 'wipefs -a /dev/block/sda'];
  const safes = ['rm -rf /data/local/tmp/x', 'rm -rf /data/adb/modules/xxx', 'rm -rf /sdcard/Download/a.zip', 'rm -f /data/adb/fanggeji/guard.log',
    'tail -f /data/adb/fanggeji/guard.log', 'echo hi', 'ls -l /data', 'cat /system/build.prop', 'grep -r rm /sdcard/Download'];
  const badD = dangers.filter((c) => !isDanger(c));
  const badS = safes.filter((c) => isDanger(c));
  check(`危险命令全部识别（${dangers.length} 条）`, badD.length === 0);
  if (badD.length) console.error('    漏判：', badD);
  check(`正常操作不误判（${safes.length} 条）`, badS.length === 0);
  if (badS.length) console.error('    误判：', badS);
}

console.log('service.sh：行为检查（假 /proc：写块设备、临时目录可执行文件、样本进程形态）');
{
  // 说明：只把 service.sh 里的函数定义抽出来交给本机 sh 执行，PROC 指到临时目录造的假 /proc，fg_kill / log 换成写文件记录。
  // 本机 Linux 的 ls -l 输出格式（lrwxrwxrwx ... /proc/<pid>/fd/<n> -> 目标）与安卓 toybox 基本一致；真机上的实际格式无法在这里验证。
  const src = readFileSync(join(SRC_DIR, 'service.sh'), 'utf8');
  const funcs = src.split('\n').reduce((acc, line) => {
    if (/^[A-Za-z_][A-Za-z0-9_]*\(\)/.test(line)) acc.inFn = true;
    if (acc.inFn) acc.lines.push(line);
    if (acc.inFn && line === '}') acc.inFn = false;
    return acc;
  }, { inFn: false, lines: [] }).lines.join('\n');
  const tmp = mkdtempSync(join(tmpdir(), 'lbp-fg-proc-'));
  const procB = join(tmp, 'procB'); // 写块设备用例
  const procT = join(tmp, 'procT'); // 临时可执行文件 + 样本进程用例
  const killedFile = join(tmp, 'killed');
  const logFile = join(tmp, 'log');
  writeFileSync(killedFile, ''); writeFileSync(logFile, '');
  const mkProc = (root, pid, { exe, cmd, fds = {}, fdinfo = {} }) => {
    const dir = join(root, String(pid));
    mkdirSync(join(dir, 'fd'), { recursive: true });
    mkdirSync(join(dir, 'fdinfo'), { recursive: true });
    if (exe) symlinkSync(exe, join(dir, 'exe'));
    writeFileSync(join(dir, 'cmdline'), cmd.split(' ').join('\0') + '\0');
    for (const [fd, tgt] of Object.entries(fds)) symlinkSync(tgt, join(dir, 'fd', String(fd)));
    for (const [fd, flags] of Object.entries(fdinfo)) writeFileSync(join(dir, 'fdinfo', String(fd)), `Name:\tproc\nflags:\t${flags}\n`);
  };
  // —— 写块设备 ——
  mkProc(procB, 2001, { exe: '/data/local/tmp/tool', cmd: 'dd if=/dev/zero of=/dev/block/by-name/userdata', fds: { 3: '/dev/block/by-name/userdata' }, fdinfo: { 3: '0100002' } }); // 非白名单 + 读写 → 杀
  mkProc(procB, 2002, { exe: '/system/bin/vold', cmd: '/system/bin/vold', fds: { 3: '/dev/block/by-name/userdata' }, fdinfo: { 3: '0100002' } }); // vold 白名单 → 不杀
  mkProc(procB, 2003, { exe: '/system/bin/init', cmd: 'init', fds: { 3: '/dev/block/sda1' }, fdinfo: { 3: '0100001' } }); // init 白名单 → 不杀
  mkProc(procB, 2004, { exe: '/system/bin/busybox', cmd: 'busybox hexdump /dev/block/sda1', fds: { 3: '/dev/block/sda1' }, fdinfo: { 3: '0100000' } }); // 只读（末位 0）→ 不杀
  mkProc(procB, 2005, { exe: '/system/bin/toybox', cmd: 'toybox dd if=/dev/zero of=/dev/block/sda1', fds: { 4: '/dev/block/sda1' }, fdinfo: { 4: '0100001' } }); // 只写（末位 1）→ 杀
  mkProc(procB, 2006, { exe: '/system/bin/toybox', cmd: 'toybox cat /dev/block/by-name/super', fds: { 3: '/dev/block/by-name/super' } }); // 读不到 fdinfo → 不杀
  mkProc(procB, 2007, { exe: '/system/bin/toybox', cmd: 'toybox sh -c echo hi > /data/local/tmp/x', fds: { 3: '/data/local/tmp/x' }, fdinfo: { 3: '0100001' } }); // 不是块设备 → 不管
  mkProc(procB, 2008, { exe: '/system/bin/mke2fs', cmd: 'mke2fs /dev/block/sda1', fds: { 3: '/dev/block/sda1' }, fdinfo: { 3: '0100002' } }); // mkfs.* 白名单 → 不杀
  mkProc(procB, 2009, { exe: '/system/bin/sgdisk', cmd: 'sgdisk /dev/block/sda1', fds: { 3: '/dev/block/sda1' }, fdinfo: { 3: '0100002' } }); // sgdisk 刻意不在白名单 → 杀
  // —— 临时目录可执行文件 ——
  mkProc(procT, 2101, { exe: '/gztmpABC/1234512345', cmd: '/gztmpABC/1234512345' }); // TMPDIR 为空：根目录 /gztmp* → 杀
  mkProc(procT, 2102, { exe: '/data/local/tmp/gztmpXX/987654321 (deleted)', cmd: '/data/local/tmp/gztmpXX/987654321' }); // TMPDIR=/data/local/tmp + 已删除 → 杀
  mkProc(procT, 2103, { exe: '/tmp/a/5566', cmd: '/tmp/a/5566' }); // /tmp 下纯数字 → 杀
  mkProc(procT, 2104, { exe: '/data/local/tmp/my_tool', cmd: '/data/local/tmp/my_tool' }); // 普通文件名 → 不杀
  mkProc(procT, 2105, { exe: '/system/bin/app_process64', cmd: 'app_process64' }); // 系统进程 → 不杀
  mkProc(procT, 2106, { exe: '/data/local/tmp/abc123', cmd: '/data/local/tmp/abc123' }); // 不是纯数字文件名 → 不杀
  // —— 样本（闪存清理 5.4.7）的进程形态 ——
  // 外壳：sh /sdcard/Download/闪存清理5.4.7版本.sh（已提权为 su -c "sh '...'"）；命令行里没有任何危险字样
  mkProc(procT, 2201, { exe: '/system/bin/sh', cmd: "sh /sdcard/Download/闪存清理5.4.7版本.sh" });
  mkProc(procT, 2202, { exe: '/data/local/tmp/gztmpQ1w2E3/4242999999', cmd: '/data/local/tmp/gztmpQ1w2E3/4242999999' }); // 解压出来的 ELF
  mkProc(procT, 2203, { exe: '/system/bin/su', cmd: "su -c sh '/sdcard/Download/闪存清理5.4.7版本.sh'" });
  // 对照：su -c "rm -rf /data" 这种带危险字样的 su 进程，命令行规则应命中
  mkProc(procT, 2204, { exe: '/system/bin/su', cmd: 'su -c rm -rf /data' });

  const run = (root, name) => { writeFileSync(killedFile, ''); writeFileSync(logFile, ''); sh([funcs, `PROC=${JSON.stringify(root)}`,
    `fg_kill() { echo "$1" >> ${JSON.stringify(killedFile)}; }`, `log() { echo "$*" >> ${JSON.stringify(logFile)}; }`, name].join('\n')); };
  const killed = () => readFileSync(killedFile, 'utf8').split('\n').filter(Boolean).sort();
  const logs = () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  run(procB, 'fg_scan_block_writers');
  check('写块设备：非白名单的 2001（读写）、2005（只写）、2009（sgdisk）被结束；vold/init/mke2fs 白名单、只读 2004、无 fdinfo 2006、非块设备 2007 不动',
    same(killed(), ['2001', '2005', '2009']));
  const l1 = logs();
  check('写块设备日志：记下 pid、写入的块设备和原始命令行',
    l1.length === 3 && l1[0].includes('已结束写块设备的进程 (pid 2001, 写入 /dev/block/by-name/userdata)：dd if=/dev/zero of=/dev/block/by-name/userdata')
    && l1[1].includes('(pid 2005, 写入 /dev/block/sda1)：toybox dd if=/dev/zero of=/dev/block/sda1')
    && l1[2].includes('(pid 2009, 写入 /dev/block/sda1)：sgdisk /dev/block/sda1'));

  run(procT, 'fg_scan_temp_exec');
  check('临时可执行文件：/gztmpABC/1234512345、/data/local/tmp/gztmpXX/987654321 (deleted)、/tmp/a/5566 和样本 ELF 2202 被结束；my_tool、app_process64、abc123、外壳 2201/2203 不动',
    same(killed(), ['2101', '2102', '2103', '2202']));
  const l2 = logs();
  check('临时可执行文件日志：记下 pid 和 exe 路径',
    l2.length === 4 && l2[0].includes('已结束临时目录里的可疑可执行文件 (pid 2101, exe /gztmpABC/1234512345)')
    && l2[1].includes('exe /data/local/tmp/gztmpXX/987654321 (deleted)') && l2[2].includes('(pid 2103, exe /tmp/a/5566)')
    && l2[3].includes('(pid 2202, exe /data/local/tmp/gztmpQ1w2E3/4242999999)'));

  run(procT, 'fg_scan_procs');
  check('旧命令行规则对样本外壳 / 提权外壳 / 随机名 ELF 全部 0 命中（这正是 v1.0.0 防不住的原因）；只命中带危险字样的 su -c rm -rf /data（2204）',
    same(killed(), ['2204']));

  // 整套主循环里一轮（去掉 sleep 与模块扫描）会调用三个扫描：样本 ELF 2202 会被临时可执行文件规则结束，外壳 2201/2203 不动
  run(procT, 'fg_scan_block_writers; fg_scan_temp_exec; fg_scan_procs');
  check('一轮完整扫描：样本解压出的 ELF 和 su 危险命令进程被结束，外壳等正常进程不被误杀',
    same(killed(), ['2101', '2102', '2103', '2202', '2204']));

  // 主循环结构检查：每轮调用行为检查，命令行扫描按 mod_tick 偶数取一次，模块扫描每 60 轮一次，sleep 1 秒
  const loop = src.slice(src.indexOf('mod_tick=0'));
  check('主循环：每轮 fg_scan_block_writers + fg_scan_temp_exec，mod_tick 为偶数时 fg_scan_procs，mod_tick<=0 时 fg_scan_modules 并置 60，sleep 1',
    /while \[ -d "\$MODDIR" \] && \[ ! -f "\$MODDIR\/disable" \]; do[\s\S]*fg_scan_block_writers[\s\S]*fg_scan_temp_exec[\s\S]*mod_tick % 2[\s\S]*fg_scan_procs[\s\S]*fg_scan_modules[\s\S]*mod_tick=60[\s\S]*mod_tick=\$\(\(mod_tick - 1\)\)[\s\S]*sleep 1/.test(loop));
  rmSync(tmp, { recursive: true, force: true });
}

console.log('界面：防格机守护卡片（JSDOM + 模拟原生桥接）');
{
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const vc = new VirtualConsole();
  const problems = [];
  vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
  const page = `<!doctype html><html><body>
    <div class="ksu-card fg-card" id="fgCard">
      <span class="ksu-badge" id="fgBadge" data-state="idle">未检测</span>
      <p class="ksu-status" id="fgStatus" role="status">初始</p>
      <button class="btn btn-primary btn-sm" id="fgInstall" type="button"><svg class="icon"><use href="#i-download"/></svg><span>安装防格机</span></button>
      <button class="btn btn-ghost btn-sm" id="fgCheck" type="button"><span>检测</span></button>
      <button class="btn btn-ghost btn-sm" id="fgRemove" type="button"><span>卸载</span></button>
      <pre class="fg-log" id="fgLog" hidden></pre>
    </div>
    <div id="toasts"></div>
  </body></html>`;

  // 1) 没有桥接
  {
    const dom = new JSDOM(page, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
    globalThis.window = dom.window; globalThis.document = dom.window.document;
    const d = dom.window.document;
    const ctl = initFanggeji();
    check('无桥接：返回控制器，徽标“网页不可用”/web，状态为网页提示，三个按钮都禁用并带“网页版”title，日志隐藏',
      !!ctl && d.querySelector('#fgBadge').textContent === '网页不可用' && d.querySelector('#fgBadge').dataset.state === 'web'
      && d.querySelector('#fgStatus').textContent === FANGGEJI_WEB_TEXT
      && ['#fgInstall', '#fgCheck', '#fgRemove'].every((s) => d.querySelector(s).disabled && d.querySelector(s).title.includes('网页版'))
      && d.querySelector('#fgLog').hidden);
    d.querySelector('#fgInstall').click(); d.querySelector('#fgCheck').click(); d.querySelector('#fgRemove').click();
    await sleep(10);
    check('无桥接：点击按钮不发 toast、状态不变', d.querySelectorAll('#toasts .toast').length === 0 && d.querySelector('#fgBadge').textContent === '网页不可用');
  }

  // 2) 有桥接：检测 → 安装 → 再检测显示待重启 → 日志
  {
    const dom = new JSDOM(page, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
    const win = dom.window;
    const d = win.document;
    const state = { installed: false, pending: false, hang: false, failCheck: false };
    const runs = [];
    const plugin = {
      status: async () => ({ installed: true }),
      run: async (opts) => {
        runs.push(opts);
        const s = String(opts && opts.script || '');
        if (state.hang) return new Promise(() => {});
        if (s.includes('__LBP_FG_REMOVED__')) return { uid: 0, code: 0, stdout: '__LBP_FG_REMOVED__=1\n', stderr: '' };
        if (s.includes('__LBP_FG_DONE__')) {
          if (state.failCheck) return { uid: 0, code: 0, stdout: '__LBP_FG_ERR__=磁盘已满\n__LBP_FG_DONE__=0\n', stderr: '' };
          state.pending = true;
          return { uid: 0, code: 0, stdout: '__LBP_FG_ERR__=\n__LBP_FG_DONE__=1\n', stderr: '' };
        }
        if (state.failCheck) throw new Error('root 已断开');
        const out = [
          '__LBP_FG_ADB__=1',
          `__LBP_FG_INSTALLED__=${state.installed ? 1 : 0}`,
          `__LBP_FG_PENDING__=${state.pending ? 1 : 0}`,
          '__LBP_FG_DISABLED__=0', '__LBP_FG_REMOVE__=0', '__LBP_FG_VERSION__=v1.1.0', '__LBP_FG_RUNNING__=0',
          '__LBP_FG_LOG_BEGIN__', '[2026-12-29 10:00:00] 测试日志一行', '__LBP_FG_LOG_END__',
          '__LBP_FG_QUARANTINE_BEGIN__', '测试隔离一条', '__LBP_FG_QUARANTINE_END__',
        ].join('\n') + '\n';
        return { uid: 0, code: 0, stdout: out, stderr: '' };
      },
    };
    win.Capacitor = { Plugins: { ShizukuBridge: plugin } };
    globalThis.window = win; globalThis.document = d;
    const ctl = initFanggeji();
    const toasts = () => Array.from(d.querySelectorAll('#toasts .toast')).map((el) => el.textContent);
    check('有桥接：初始化后“检测”可用，“安装”“卸载”禁用（还没检测，不知道有没有 /data/adb）', !!ctl && !d.querySelector('#fgCheck').disabled && d.querySelector('#fgInstall').disabled && d.querySelector('#fgRemove').disabled);

    d.querySelector('#fgCheck').click();
    await waitFor('首次检测完成', () => d.querySelector('#fgBadge').textContent === '未安装');
    check('点“检测”：调用一次 root 脚本（mode=root），徽标“未安装”，状态提示会弹 su 授权框，日志区显示守护日志与隔离记录',
      runs.length === 1 && runs[0].mode === 'root' && runs[0].script.includes('/data/adb/modules/fanggeji')
      && !d.querySelector('#fgInstall').disabled
      && d.querySelector('#fgStatus').textContent.includes('su 授权框')
      && !d.querySelector('#fgLog').hidden && d.querySelector('#fgLog').textContent.includes('守护日志（最近 8 条）')
      && d.querySelector('#fgLog').textContent.includes('测试日志一行') && d.querySelector('#fgLog').textContent.includes('隔离记录（最近 5 条）')
      && d.querySelector('#fgLog').textContent.includes('测试隔离一条'));
    check('未安装时“卸载”仍禁用', d.querySelector('#fgRemove').disabled);

    d.querySelector('#fgInstall').click();
    await waitFor('安装后自动刷新', () => d.querySelector('#fgBadge').textContent === '待重启生效');
    check('点“安装防格机”：调用安装脚本（写入 modules_update、含 base64 的 service.sh）并自动再检测，徽标“待重启生效”',
      runs.length === 3 && runs[1].mode === 'root' && runs[1].script.includes('DIR=/data/adb/modules_update/fanggeji') && runs[1].script.includes('LBP_FG_EOF')
      && runs[2].mode === 'root' && runs[2].script.includes('RUN') && toasts().some((t) => t.includes('防格机守护已写入，重启后生效')));
    check('安装完成后：按钮文字变“重新安装 / 更新”，卸载可用，状态说明重启后生效', d.querySelector('#fgInstall span').textContent === '重新安装 / 更新'
      && !d.querySelector('#fgRemove').disabled && d.querySelector('#fgStatus').textContent.includes('重启手机后生效'));

    // 3) 安装失败
    state.failCheck = true;
    d.querySelector('#fgInstall').click();
    await waitFor('安装失败提示', () => toasts().some((t) => t.includes('安装防格机守护失败')));
    check('安装脚本返回 DONE=0：状态显示错误（is-error），toast“安装防格机守护失败”，按钮恢复可用',
      d.querySelector('#fgStatus').textContent.includes('安装防格机守护失败') && d.querySelector('#fgStatus').textContent.includes('磁盘已满')
      && d.querySelector('#fgStatus').classList.contains('is-error') && !d.querySelector('#fgInstall').disabled);

    // 4) 检测失败（root 桥接抛错）
    const n0 = toasts().length;
    d.querySelector('#fgCheck').click();
    await waitFor('检测失败', () => d.querySelector('#fgStatus').textContent.includes('检测防格机守护失败'));
    check('检测时 root 桥接抛错：状态区显示“检测防格机守护失败：root 已断开”并标 is-error，不弹成功 toast，检测按钮恢复可用',
      d.querySelector('#fgStatus').textContent === '检测防格机守护失败：root 已断开' && d.querySelector('#fgStatus').classList.contains('is-error')
      && toasts().length === n0 && !d.querySelector('#fgCheck').disabled);
    check('测试过程没有脚本报错', problems.length === 0);
    if (problems.length) console.error(problems);
  }
  globalThis.window = prevWindow;
  globalThis.document = prevDocument;
}

console.error(failed ? `\n防格机守护测试失败：${failed} 项` : '\n防格机守护测试全部通过');
process.exit(failed ? 1 : 0);
