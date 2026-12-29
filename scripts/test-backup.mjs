// 备份与恢复 + 便签导出 / 字数 / 删除撤销 测试：在 jsdom + fake-indexeddb 里跑真实模块。
// 运行：node scripts/test-backup.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import 'fake-indexeddb/auto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

let failed = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}`); failed++; }
}

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
vc.on('error', (...args) => problems.push(args.join(' ')));

const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
window.scrollTo = () => {};
window.indexedDB = indexedDB;
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.history = window.history;
globalThis.localStorage = window.localStorage;
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;
globalThis.URL.createObjectURL = () => 'blob:mock';
globalThis.URL.revokeObjectURL = () => {};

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

const mod = (name) => import(pathToFileURL(join(ROOT, 'js', name)).href);
const db = await mod('db.js');
const backup = await mod('backup.js');
const { initNotes, noteToText } = await mod('notes.js');

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const throwsMsg = (fn, part) => {
  try { fn(); return false; } catch (err) { return String(err.message).includes(part); }
};

/* ---------- 纯函数 ---------- */
console.log('备份格式');
const built = backup.buildBackup({ notes: [{ id: 'n1' }], alarm: [{ id: 'ignored' }] }, 0);
check('buildBackup 固定字段与时间', built.app === 'lanpiben' && built.format === 1
  && built.exportedAt === '1970-01-01T00:00:00.000Z');
check('buildBackup 只保留已知分区并补空列表',
  backup.BACKUP_STORES.every((s) => Array.isArray(built.stores[s]))
  && built.stores.notes.length === 1 && !('alarm' in built.stores));
check('parseBackup 拒绝坏 JSON', throwsMsg(() => backup.parseBackup('{oops'), 'JSON'));
check('validateBackup 拒绝非对象', throwsMsg(() => backup.validateBackup(null), '无法识别'));
check('validateBackup 拒绝别的应用', throwsMsg(() => backup.validateBackup({ app: 'other', format: 1, stores: {} }), '不是蓝皮本'));
check('validateBackup 拒绝未知版本', throwsMsg(() => backup.validateBackup({ app: 'lanpiben', format: 99, stores: {} }), '版本'));
check('validateBackup 拒绝非列表分区', throwsMsg(() => backup.validateBackup({ app: 'lanpiben', format: 1, stores: { notes: 'x' } }), '不是列表'));
const validated = backup.validateBackup({ app: 'lanpiben', format: 1, stores: { notes: [{ id: 'a' }, { noId: 1 }, null, { id: '' }] } });
check('validateBackup 过滤没有 id 的脏记录', validated.notes.length === 1 && validated.notes[0].id === 'a'
  && validated.sketchFallback === undefined && validated.sketches.length === 0);

/* ---------- 二进制字段 ---------- */
console.log('二进制字段');
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
const encoded = await backup.encodeBinary({
  id: 'row',
  salt: new Uint8Array([1, 2, 3, 250]),
  check: { iv: new Uint8Array([5]), ct: new Uint8Array([9, 8, 7]).buffer },
  blob: new Blob([bytes], { type: 'image/png' }),
  nested: [{ at: 123, ok: true }],
});
const encodedJson = JSON.stringify(encoded);
check('Uint8Array / ArrayBuffer / Blob 编码成 __b64 / __blob',
  encodedJson.includes('"__b64"') && encodedJson.includes('"__blob"') && encodedJson.includes('"image/png"'));
const decoded = backup.decodeBinary(JSON.parse(encodedJson));
check('Uint8Array 还原后字节一致', decoded.salt instanceof Uint8Array && sameBytes(decoded.salt, [1, 2, 3, 250]));
check('嵌套的 ArrayBuffer 还原成字节', decoded.check.iv instanceof Uint8Array && sameBytes(decoded.check.iv, [5])
  && decoded.check.ct instanceof Uint8Array && sameBytes(decoded.check.ct, [9, 8, 7]));
check('Blob 还原后类型、大小、内容一致', decoded.blob instanceof Blob && decoded.blob.type === 'image/png'
  && sameBytes(new Uint8Array(await decoded.blob.arrayBuffer()), bytes));
check('普通字段原样保留', decoded.nested[0].at === 123 && decoded.nested[0].ok === true && decoded.id === 'row');

/* ---------- 导出 → 恢复（覆盖本机） ---------- */
console.log('恢复备份');
const now = Date.now();
await db.put('notes', { id: 'n1', title: '备份里的便签', body: '正文 A', pinned: true, createdAt: now, updatedAt: now });
await db.put('todos', { id: 't1', text: '备份里的待办', done: false, pinned: false, createdAt: now, doneAt: 0 });
await db.put('ledger', { id: 'l1', type: 'expense', cents: 1250, category: '餐饮', note: '午饭', date: '2026-12-01', createdAt: now });
await db.put('vault', {
  id: 'meta', salt: new Uint8Array([7, 7, 7]), iterations: 310000,
  check: { iv: new Uint8Array([1, 1]), ct: new Uint8Array([2, 2, 2]).buffer }, hint: '提示',
});
await db.put('vault', { id: 'v1', iv: new Uint8Array([3, 3]), ct: new Uint8Array([4, 4, 4, 4]).buffer, updatedAt: now });
await db.put('sketches', {
  id: 's1', name: '涂鸦 1', mime: 'image/png', size: bytes.length, createdAt: now,
  width: 10, height: 10, blob: new Blob([bytes], { type: 'image/png' }),
});

const data = {};
for (const name of backup.BACKUP_STORES) data[name] = await backup.encodeBinary(await db.all(name));
const backupText = JSON.stringify(backup.buildBackup(data));

// 本机换成别的内容，模拟“恢复覆盖”
for (const name of backup.BACKUP_STORES) await db.clear(name);
await db.put('notes', { id: 'old', title: '恢复前就有的便签', body: '会被覆盖', pinned: false, createdAt: now, updatedAt: now });
await db.put('tracks', { id: 'tr1', name: '歌.mp3', blob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }) });

const restorePromise = backup.restoreBackup(backupText);
await waitFor('恢复确认弹窗', () => !$('#dialog').hidden);
check('确认弹窗说明包含分区和记录数', $('#dialogMsg').textContent.includes('便签 1 条') && $('#dialogMsg').textContent.includes('密码本'));
check('确认弹窗提醒录音和音频库不受影响', $('#dialogMsg').textContent.includes('录音和音频库不受影响'));
$('#dialogOk').click();
const restored = await restorePromise;
check('restoreBackup 返回 true', restored === true);
const notesAfter = await db.all('notes');
check('便签被备份内容覆盖（旧便签不在了）', notesAfter.length === 1 && notesAfter[0].id === 'n1' && notesAfter[0].body === '正文 A');
check('待办 / 账目恢复', (await db.all('todos')).length === 1 && (await db.all('ledger'))[0].cents === 1250);
const vaultAfter = await db.all('vault');
const metaAfter = vaultAfter.find((r) => r.id === 'meta');
const entryAfter = vaultAfter.find((r) => r.id === 'v1');
check('密码本 meta 恢复为 Uint8Array 盐值', metaAfter && metaAfter.salt instanceof Uint8Array && sameBytes(metaAfter.salt, [7, 7, 7])
  && metaAfter.iterations === 310000 && metaAfter.hint === '提示');
check('密码本密文 / IV 字节一致', entryAfter && sameBytes(entryAfter.iv, [3, 3]) && sameBytes(entryAfter.ct, [4, 4, 4, 4])
  && sameBytes(metaAfter.check.iv, [1, 1]) && sameBytes(metaAfter.check.ct, [2, 2, 2]));
const sketchAfter = (await db.all('sketches'))[0];
check('涂鸦 Blob 恢复且内容一致', sketchAfter && sketchAfter.blob instanceof Blob
  && sameBytes(new Uint8Array(await sketchAfter.blob.arrayBuffer()), bytes));
check('音频库不受恢复影响', (await db.all('tracks')).length === 1);

// 取消恢复时不应改数据
const cancelText = JSON.stringify(backup.buildBackup({ todos: [{ id: 't2', text: '不该出现', done: false, pinned: false, createdAt: now, doneAt: 0 }] }));
const cancelPromise = backup.restoreBackup(cancelText);
await waitFor('第二次确认弹窗', () => !$('#dialog').hidden);
$('#dialogCancel').click();
check('取消恢复返回 false 且数据不变', (await cancelPromise) === false && (await db.all('todos'))[0].id === 't1');

/* ---------- 便签：导出文本 / 字数 / 删除撤销 ---------- */
console.log('便签优化');
check('noteToText 输出标题 + 空行 + 正文', noteToText({ title: ' 周末计划 ', body: '买牛奶\n\n写作业  \n' }) === '周末计划\n\n买牛奶\n\n写作业\n');
check('noteToText 无标题用“无标题”，空正文只留标题', noteToText({ title: '', body: '' }) === '无标题\n' && noteToText({ title: '只有标题', body: '   ' }) === '只有标题\n');

for (const name of backup.BACKUP_STORES) await db.clear(name);
await db.put('notes', { id: 'undo1', title: '测试撤销', body: '原来的正文', pinned: false, createdAt: now, updatedAt: now });
await initNotes();
await waitFor('便签卡片出现', () => !!$('.note-card'));
check('页面底部的备份 / 恢复按钮存在', !!$('#backupExportBtn') && !!$('#backupImportBtn') && !!$('#backupFile'));

$('.note-open').click();
await waitFor('编辑页打开', () => !$('#editor').hidden);
const bodyEl = $('#noteBody');
bodyEl.value = '你好 世界';
bodyEl.dispatchEvent(new window.Event('input', { bubbles: true }));
check('编辑页实时显示正文字数（不计空白）', $('#noteCount').textContent === '4 字');
check('输入后出现导出按钮', !!$('#noteExport'));

// 不保存直接返回，确认“继续编辑”，再返回并放弃
$('#editorBack').click();
await waitFor('放弃修改弹窗', () => !$('#dialog').hidden);
$('#dialogCancel').click();
await waitFor('弹窗关闭', () => $('#dialog').hidden);
$('#editorBack').click();
await waitFor('第二次弹窗', () => !$('#dialog').hidden);
$('#dialogOk').click();
await waitFor('回到列表', () => $('#editor').hidden);
check('放弃修改后内容未变', (await db.all('notes'))[0].body === '原来的正文');

// 删除 → 撤销
$('.note-card [data-act="delete"]').click();
await waitFor('删除确认弹窗', () => !$('#dialog').hidden);
$('#dialogOk').click();
await waitFor('便签被删', async () => (await db.all('notes')).length === 0);
await waitFor('撤销提示出现', () => $$('.toast-action').length > 0);
const undoBtn = $$('.toast-action').pop();
check('删除后提示条带“撤销”按钮', undoBtn && undoBtn.textContent === '撤销');
undoBtn.click();
await waitFor('便签被恢复', async () => (await db.all('notes')).length === 1);
const revived = (await db.all('notes'))[0];
check('撤销后便签内容原样恢复', revived.id === 'undo1' && revived.title === '测试撤销' && revived.body === '原来的正文');
await waitFor('列表重新出现便签', () => !!$('.note-card') && $('.note-title').textContent === '测试撤销');

check('测试过程没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n备份与便签优化测试失败：${failed} 项` : '\n备份与便签优化测试全部通过');
process.exit(failed ? 1 : 0);
