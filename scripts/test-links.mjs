// 便签 ↔ 待办 关联测试：便签转待办、来源标记、跳回原便签、原便签删除后的处理、撤销恢复后重新关联。
// 运行：node scripts/test-links.mjs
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
globalThis.localStorage = window.localStorage;
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;

const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const submit = (sel) => $(sel).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
const input = (sel, value) => {
  const el = $(sel);
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
};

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
const todoMod = await mod('todo.js');
const notesMod = await mod('notes.js');
const { initTodo, todosFromNote } = todoMod;
const { initNotes, openNoteById, noteTitleById } = notesMod;

/* ---------- 纯函数 ---------- */
console.log('便签正文拆成待办');
check('按行拆分，去掉列表符号、空行和重复项',
  JSON.stringify(todosFromNote('周末计划', '- 买牛奶\n* 写作业\n1. 跑步\n2、早睡\n[ ] 倒垃圾\n[x] 已经做的\n\n- 买牛奶'))
  === JSON.stringify(['买牛奶', '写作业', '跑步', '早睡', '倒垃圾', '已经做的']));
check('正文为空时用标题', JSON.stringify(todosFromNote('只有标题', '  \n ')) === JSON.stringify(['只有标题']));
check('标题和正文都为空时返回空数组', todosFromNote('', '   ').length === 0);
check('单行内多余空白折叠，超长截到 120 字', todosFromNote('', `a   b\t c\n${'长'.repeat(130)}`)[0] === 'a b c'
  && todosFromNote('', '长'.repeat(130))[0].length === todoMod.TODO_TEXT_MAX);
check('只在开头的列表符号会被去掉（正文中间的 - 保留）', todosFromNote('', 'A - B')[0] === 'A - B');
check('最多 50 条', todosFromNote('', Array.from({ length: 60 }, (_, i) => `第${i}件`).join('\n')).length === 50);

/* ---------- 界面流程 ---------- */
console.log('便签 → 待办');
const switched = [];
await initNotes({ goToTab: (tab) => switched.push(tab) });
await initTodo({ openNote: openNoteById, getNoteTitle: noteTitleById });

// 先手动加一条同名待办，验证不会影响便签转出来的待办
$('#todoInput').value = '牛奶';
submit('#todoForm');
await waitFor('手动待办入库', async () => (await db.all('todos')).length === 1);
check('手动添加的待办没有来源标记', $$('.todo-item .todo-source').length === 0
  && !$('.todo-meta').textContent.includes('来自便签'));

$('#newNoteBtn').click();
await waitFor('编辑页打开', () => !$('#editor').hidden);
input('#noteTitle', '购物清单');
input('#noteBody', '- 牛奶\n- 面包\n- 鸡蛋');
check('编辑页有“转待办”按钮', !!$('#noteToTodo') && !$('#noteToTodo').hidden);

$('#noteToTodo').click();
await waitFor('3 条来源待办入库', async () => (await db.all('todos')).length === 4);
const notesAfter = await db.all('notes');
check('转待办时未保存的新便签会自动保存', notesAfter.length === 1 && notesAfter[0].title === '购物清单' && notesAfter[0].body === '- 牛奶\n- 面包\n- 鸡蛋');
const noteId = notesAfter[0].id;
check('编辑页仍保持打开，且已标记为已保存', !$('#editor').hidden && $('#noteStamp').textContent === '已保存' && !$('#noteDelete').hidden);
const allTodos = await db.all('todos');
const sourced = allTodos.filter((t) => t.sourceNoteId === noteId);
check('待办记录了来源便签 id 和标题', sourced.length === 3 && sourced.every((t) => t.sourceNoteId === noteId && t.sourceTitle === '购物清单'));
check('三条待办文字正确（牛奶、面包、鸡蛋）',
  JSON.stringify(sourced.map((t) => t.text).sort()) === JSON.stringify(['鸡蛋', '面包', '牛奶'].sort()));
check('同名的手动待办不会被当成重复（便签来源单独去重）', allTodos.length === 4 && allTodos.some((t) => !t.sourceNoteId && t.text === '牛奶'));

const items = $$('.todo-item');
check('列表里 3 条待办带“来自便签《购物清单》”标记', items.filter((el) => el.querySelector('.todo-meta').textContent.includes('来自便签《购物清单》')).length === 3);
check('带来源的待办有打开原便签的按钮', $$('.todo-source').length === 3);

// 同一内容再次转待办：全部跳过
$('#noteToTodo').click();
await waitFor('重复转换提示', () => $$('.toast').some((el) => el.textContent.includes('已经在待办里了')));
await sleep(60);
check('重复转待办不会重复写入数据库', (await db.all('todos')).length === 4);

// 修改标题并新增一行后再转
input('#noteTitle', '购物清单（改）');
input('#noteBody', '- 牛奶\n- 面包\n- 鸡蛋\n- 水果');
$('#noteToTodo').click();
await waitFor('新增 1 条待办', async () => (await db.all('todos')).length === 5);
const afterEdit = await db.all('todos');
check('只新增了新的那一行（跳过 3 条重复）', afterEdit.filter((t) => t.sourceNoteId === noteId).length === 4
  && afterEdit.some((t) => t.text === '水果' && t.sourceNoteId === noteId));
check('便签的新标题已保存到数据库', (await db.get('notes', noteId)).title === '购物清单（改）');
check('待办 meta 实时显示改过的便签标题', $$('.todo-item').filter((el) => el.querySelector('.todo-meta').textContent.includes('来自便签《购物清单（改）》')).length === 4);
const labelsNow = $$('.todo-item .todo-label').map((el) => el.textContent);
check('同一批转出的待办保持便签里的先后（牛奶在面包、鸡蛋之前）',
  labelsNow.indexOf('牛奶') !== -1 && labelsNow.indexOf('牛奶') < labelsNow.indexOf('面包') && labelsNow.indexOf('面包') < labelsNow.indexOf('鸡蛋'));
check('新加的一行排在最前面', labelsNow[0] === '水果');

// 返回列表（已保存，不会弹确认框）
$('#editorBack').click();
await waitFor('编辑页关闭', () => $('#editor').hidden);
check('保存后返回不再弹“放弃修改”', $('#dialog').hidden);

console.log('从待办跳回便签');
const firstSourceBtn = $('.todo-item .todo-source');
check('有打开来源便签的按钮', !!firstSourceBtn);
firstSourceBtn.click();
await waitFor('编辑页重新打开', () => !$('#editor').hidden);
check('跳回时切到便签分区', switched[switched.length - 1] === 'notes');
check('打开的是来源便签，内容和标题正确', $('#noteTitle').value === '购物清单（改）' && $('#noteBody').value.includes('- 水果'));
$('#editorBack').click();
await waitFor('编辑页关闭', () => $('#editor').hidden);

check('openNoteById 查不到时返回 false', (await openNoteById('not-exist')) === false);
check('noteTitleById 对不存在的便签返回 null', noteTitleById('not-exist') === null);

// 数据库里有、但内存列表里没有的便签也能打开
await db.put('notes', { id: 'db-only', title: '只在库里的便签', body: '正文', pinned: false, createdAt: Date.now(), updatedAt: Date.now() });
check('openNoteById 会回数据库确认并打开', (await openNoteById('db-only')) === true && $('#noteTitle').value === '只在库里的便签');
$('#editorBack').click();
await waitFor('编辑页关闭', () => $('#editor').hidden);

console.log('便签改名后待办同步');
await openNoteById(noteId);
await waitFor('来源便签打开', () => !$('#editor').hidden && $('#noteTitle').value === '购物清单（改）');
input('#noteTitle', '购物清单（再改）');
$('#editorSave').click();
await waitFor('改名保存后编辑页关闭', () => $('#editor').hidden);
await waitFor('待办里的来源标题同步', () => $$('.todo-item .todo-meta').filter((el) => el.textContent.includes('来自便签《购物清单（再改）》')).length === 4);
check('便签改名保存后，待办里的来源标题立即同步', (await db.get('notes', noteId)).title === '购物清单（再改）');

console.log('原便签删除后的关联');
// 列表里有两张便签，找到“购物清单（再改）”那张删掉
const cards = $$('.note-card');
check('便签列表有 2 张卡片', cards.length === 2);
const targetCard = cards.find((el) => el.querySelector('.note-title').textContent === '购物清单（再改）');
targetCard.querySelector('[data-act="delete"]').click();
await waitFor('删除确认弹窗', () => !$('#dialog').hidden);
$('#dialogOk').click();
await waitFor('便签被删除', async () => (await db.all('notes')).length === 1);
await waitFor('待办列表刷新为已删除', () => $$('.todo-item .todo-meta').filter((el) => el.textContent.includes('（已删除）')).length === 4);

const afterDelete = $$('.todo-item');
const derived = afterDelete.filter((el) => el.querySelector('.todo-meta').textContent.includes('来自便签'));
check('原便签删除后，4 条待办仍保留，meta 标明“（已删除）”',
  derived.length === 4 && derived.every((el) => el.querySelector('.todo-meta').textContent.includes('（已删除）')));
check('原便签删除后不再显示跳回按钮', $$('.todo-source').length === 0);

// 撤销删除：关联恢复
const undoBtn = $$('.toast-action').pop();
check('删除后有撤销按钮', !!undoBtn);
undoBtn.click();
await waitFor('便签被恢复', async () => (await db.all('notes')).length === 2);
await waitFor('待办列表恢复来源标题', () => $$('.todo-source').length === 4);
check('撤销恢复后待办重新显示来源标题并带回跳按钮',
  $$('.todo-item').filter((el) => el.querySelector('.todo-meta').textContent.includes('来自便签《购物清单（再改）》')).length === 4
  && $$('.todo-source').length === 4);

// 手动待办不带来源标记
const manual = $$('.todo-item').find((el) => !el.querySelector('.todo-source') && el.querySelector('.todo-label').textContent === '牛奶');
check('手动待办仍不带来源标记', !!manual && !manual.querySelector('.todo-meta').textContent.includes('来自便签'));

// 待办被删除不影响便签
const srcItem = $$('.todo-item').find((el) => el.querySelector('.todo-source'));
srcItem.querySelector('[data-act="delete"]').click();
await waitFor('待办删除弹窗', () => !$('#dialog').hidden);
$('#dialogOk').click();
await waitFor('待办被删除', async () => (await db.all('todos')).length === 4);
check('删除一条来源待办后，其余 3 条来源待办和 2 条便签都还在',
  $$('.todo-source').length === 3 && (await db.get('notes', noteId)) !== undefined);

check('测试过程没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n便签与待办关联测试失败：${failed} 项` : '\n便签与待办关联测试全部通过');
process.exit(failed ? 1 : 0);
