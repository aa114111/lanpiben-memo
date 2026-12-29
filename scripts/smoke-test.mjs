// 集成冒烟测试：在 jsdom + fake-indexeddb 里跑真实的页面模块，
// 覆盖便签增删改、密码本初始化 / 加密存储 / 锁定 / 解锁。
// 运行：npm test
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import 'fake-indexeddb/auto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

const problems = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', (err) => {
  if (!/Not implemented/.test(err.message)) problems.push(`jsdomError: ${err.message}`);
});
virtualConsole.on('error', (...args) => problems.push(`console.error: ${args.join(' ')}`));

const dom = new JSDOM(html, {
  url: 'https://localhost/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
  virtualConsole,
});
const { window } = dom;
window.scrollTo = () => {};
window.indexedDB = indexedDB;
window.IDBKeyRange = IDBKeyRange;
Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
if (!window.CSS) window.CSS = {};
if (!window.CSS.escape) window.CSS.escape = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);

// 把 jsdom 的全局对象挂到 Node 全局，页面模块直接用
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.history = window.history;
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.CSS = window.CSS;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.CustomEvent = window.CustomEvent;
globalThis.Node = window.Node;
globalThis.Audio = window.Audio;

const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeout = 4000) {
  const start = Date.now();
  for (;;) {
    let ok = false;
    try { ok = await fn(); } catch (_) { ok = false; }
    if (ok) return;
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`);
    await sleep(25);
  }
}

let passed = 0;
function check(label, condition) {
  if (!condition) throw new Error(`断言失败：${label}`);
  passed++;
  console.log(`  ✓ ${label}`);
}

function setValue(sel, value) {
  const el = $(sel);
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function click(sel) {
  const el = $(sel);
  if (!el) throw new Error(`找不到元素 ${sel}`);
  el.click();
}

function submit(sel) {
  const form = $(sel);
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}

async function main() {
  // 启动应用（app.js 会调用 boot()）
  await import(pathToFileURL(join(ROOT, 'js', 'app.js')).href);
  const db = await import(pathToFileURL(join(ROOT, 'js', 'db.js')).href);

  await waitFor('应用初始化', () => !$('#notesEmpty').hidden && !$('#vaultSetup').hidden);
  check('启动后显示便签空状态与密码本设置页', true);
  check('日期行已填充', /星期/.test($('#todayLine').textContent));

  /* ---------- 便签 ---------- */
  console.log('便签');
  click('#newNoteBtn');
  check('点“新建”打开编辑页', !$('#editor').hidden);
  setValue('#noteTitle', '周末要买的东西');
  setValue('#noteBody', '牛奶两盒、鸡蛋一板。\n顺路取干洗的外套。');
  check('输入后提示有未保存修改', $('#noteStamp').textContent.includes('未保存'));
  click('#editorSave');
  await waitFor('便签保存', () => $('#editor').hidden && $$('.note-card').length === 1);
  check('列表出现新便签', $('.note-card .note-title').textContent === '周末要买的东西');
  let rows = await db.all('notes');
  check('IndexedDB 里有 1 条便签', rows.length === 1 && rows[0].body.includes('牛奶'));

  click('.note-card [data-act="pin"]');
  await waitFor('置顶', async () => (await db.all('notes'))[0].pinned === true);
  check('置顶后列表显示“置顶”标记', !!$('.note-card.is-pinned .pin-flag'));

  click('.note-card [data-act="open"]');
  await waitFor('打开编辑页', () => !$('#editor').hidden);
  setValue('#noteBody', '改了一半的内容');
  click('#editorBack');
  await waitFor('放弃确认弹窗', () => !$('#dialog').hidden);
  click('#dialogCancel');
  check('选“继续编辑”留在编辑页', !$('#editor').hidden);
  click('#editorBack');
  await waitFor('放弃确认弹窗再次出现', () => !$('#dialog').hidden);
  click('#dialogOk');
  await waitFor('返回列表', () => $('#editor').hidden);
  rows = await db.all('notes');
  check('放弃修改后数据库内容未变', rows[0].body.includes('牛奶') && !rows[0].body.includes('改了一半'));

  // 搜索
  setValue('#noteSearch', '鸡蛋');
  check('搜索命中时显示便签', $$('.note-card').length === 1);
  setValue('#noteSearch', '不存在的词');
  check('搜索无结果时显示提示', !$('#notesEmpty').hidden && $('#notesEmptyTitle').textContent.includes('没有找到'));
  setValue('#noteSearch', '');

  // 删除
  click('.note-card [data-act="delete"]');
  await waitFor('删除确认弹窗', () => !$('#dialog').hidden);
  click('#dialogOk');
  await waitFor('便签删除', async () => (await db.all('notes')).length === 0);
  check('删除后回到空状态', !$('#notesEmpty').hidden);

  /* ---------- 密码本 ---------- */
  console.log('密码本');
  click('#tab-vault');
  check('切到密码页显示设置主密码', !$('#panel-vault').hidden && !$('#vaultSetup').hidden);

  setValue('#setupPass1', '123');
  setValue('#setupPass2', '123');
  submit('#vaultSetupForm');
  await waitFor('短密码提示', () => !$('#setupError').hidden);
  check('主密码少于 6 位会被拒绝', $('#setupError').textContent.includes('至少 6 位'));

  setValue('#setupPass1', 'lanpiben-2026');
  setValue('#setupPass2', 'lanpiben-2027');
  submit('#vaultSetupForm');
  await waitFor('不一致提示', () => $('#setupError').textContent.includes('不一致'));
  check('两次输入不一致会被拒绝', true);

  setValue('#setupPass2', 'lanpiben-2026');
  setValue('#setupHint', '测试提示：蓝皮本');
  submit('#vaultSetupForm');
  await waitFor('创建密码本', () => !$('#vaultOpen').hidden, 8000);
  check('创建后进入已解锁视图', $('#vaultSetup').hidden && $('#vaultLocked').hidden);
  check('空密码本显示空状态', !$('#vaultEmpty').hidden);

  click('#newEntryBtn');
  await waitFor('打开条目编辑页', () => !$('#entryEditor').hidden);
  click('#entrySave');
  await waitFor('名称必填提示', () => !$('#entryError').hidden);
  check('不填名称不能保存', $('#entryError').textContent.includes('名称'));

  click('#entryGen');
  check('“生成随机密码”填入 16 位密码', $('#entryPass').value.length === 16);

  setValue('#entryName', '公司邮箱');
  setValue('#entryUser', 'me@example.com');
  setValue('#entryPass', 'Tr0ub4dor&3-测试');
  setValue('#entryNote', '密保问题：第一只宠物的名字');
  click('#entrySave');
  await waitFor('条目保存', () => $('#entryEditor').hidden && $$('.entry-item').length === 1);
  check('列表显示条目名称', $('.entry-name').textContent === '公司邮箱');
  check('密码默认以圆点遮挡', !$('.entry-item').textContent.includes('Tr0ub4dor'));

  const vaultRows = await db.all('vault');
  const stored = vaultRows.find((r) => r.id !== 'meta');
  const meta = vaultRows.find((r) => r.id === 'meta');
  const storedText = JSON.stringify(stored) + JSON.stringify(meta);
  check('数据库里有 meta 和 1 条密文', vaultRows.length === 2 && !!stored.ct && !!stored.iv);
  check('数据库里找不到明文密码或账号', !storedText.includes('Tr0ub4dor') && !storedText.includes('me@example.com') && !storedText.includes('公司邮箱'));
  check('meta 中不保存主密码', !storedText.includes('lanpiben-2026'));

  click('.entry-item [data-act="reveal"]');
  await waitFor('显示密码', () => $('.entry-item').textContent.includes('Tr0ub4dor&3-测试'));
  check('点眼睛可显示密码明文', true);
  click('.entry-item [data-act="reveal"]');
  await waitFor('隐藏密码', () => !$('.entry-item').textContent.includes('Tr0ub4dor'));
  check('再点一次恢复遮挡', true);

  // 编辑条目
  click('.entry-item [data-act="edit"]');
  await waitFor('打开编辑条目', () => !$('#entryEditor').hidden);
  check('编辑页回填原有内容', $('#entryName').value === '公司邮箱' && $('#entryPass').value === 'Tr0ub4dor&3-测试');
  setValue('#entryName', '公司邮箱（新）');
  click('#entrySave');
  await waitFor('条目更新', () => $('.entry-name').textContent === '公司邮箱（新）');
  check('修改后条目已更新', (await db.all('vault')).length === 2);
  check('编辑页关闭后清空了输入框', $('#entryPass').value === '');

  // 再加一条用于测试搜索与删除
  click('#newEntryBtn');
  await waitFor('再次打开条目编辑页', () => !$('#entryEditor').hidden);
  setValue('#entryName', '购物网站');
  setValue('#entryUser', 'shopper@example.com');
  setValue('#entryPass', 'another-secret-9');
  click('#entrySave');
  await waitFor('第二条保存', () => $$('.entry-item').length === 2);
  setValue('#vaultSearch', '购物');
  check('按名称搜索过滤条目', $$('.entry-item').length === 1 && $('.entry-name').textContent === '购物网站');
  setValue('#vaultSearch', 'me@example.com');
  check('按账号搜索过滤条目', $$('.entry-item').length === 1 && $('.entry-name').textContent === '公司邮箱（新）');
  setValue('#vaultSearch', '');

  // 锁定
  click('#lockBtn');
  await waitFor('锁定', () => !$('#vaultLocked').hidden);
  check('锁定后显示解锁页', $('#vaultOpen').hidden && $$('.entry-item').length === 0);
  check('解锁页显示密码提示', !$('#vaultHintLine').hidden && $('#vaultHintLine').textContent.includes('测试提示'));
  await sleep(2600); // 等锁定提示消失，避免影响后续文本判断

  setValue('#unlockPass', 'wrong-password');
  submit('#vaultUnlockForm');
  await waitFor('错误提示', () => !$('#unlockError').hidden, 8000);
  check('错误主密码无法解锁', $('#unlockError').textContent.includes('不正确') && $('#vaultOpen').hidden);

  setValue('#unlockPass', 'lanpiben-2026');
  submit('#vaultUnlockForm');
  await waitFor('解锁成功', () => !$('#vaultOpen').hidden, 8000);
  check('正确主密码解锁并恢复 2 条记录', $$('.entry-item').length === 2);

  click('.entry-item [data-act="delete"]');
  await waitFor('删除条目确认', () => !$('#dialog').hidden);
  click('#dialogOk');
  await waitFor('删除条目', () => $$('.entry-item').length === 1);
  check('删除条目后数据库剩 meta + 1 条', (await db.all('vault')).length === 2);

  // 分区切换
  click('#tab-music');
  check('切到 MP3 分区', !$('#panel-music').hidden && $('#panel-music').classList.contains('is-active'));
  check('MP3 空状态可见', !$('#musicEmpty').hidden);
  click('#tab-record');
  check('切到录音分区', !$('#panel-record').hidden && $('#recState').textContent.includes('点击开始录音'));

  // 刷新后应回到锁定状态（新开页面实例模拟）
  check('浏览器无新报错', problems.length === 0);
  if (problems.length) console.log(problems.join('\n'));

  console.log(`\n全部通过：${passed} 项断言`);
  // 应用里有常驻定时器（闹钟）和两个游戏持续运行的动画循环，jsdom 窗口关掉后事件循环也不会自己空下来；
  // 测试结论已经出来，刷完输出后主动退出，避免 npm test 卡在这一步
  dom.window.close();
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(0);
}

main().catch(async (err) => {
  console.error('\n测试失败：', err.message);
  if (problems.length) console.error(problems.join('\n'));
  try { dom.window.close(); } catch (_) { /* 忽略 */ }
  await new Promise((resolve) => process.stdout.write('', resolve));
  process.exit(1);
});
