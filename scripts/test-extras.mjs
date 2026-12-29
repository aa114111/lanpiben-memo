// 待办清单 / 记账本 / 倒数日 / 涂鸦页 测试：在 jsdom + fake-indexeddb 里跑真实模块。
// 运行：node scripts/test-extras.mjs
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
globalThis.URL.createObjectURL = () => 'blob:mock';
globalThis.URL.revokeObjectURL = () => {};

const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const submit = (sel) => $(sel).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
const clickOk = () => $('#dialogOk').click();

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

const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const daysLater = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const today = ymd(new Date());

const { initTodo } = await import(pathToFileURL(join(ROOT, 'js', 'todo.js')).href);
const { initLedger, fmtMoney, parseAmount } = await import(pathToFileURL(join(ROOT, 'js', 'ledger.js')).href);
const { initDays, daysFromToday } = await import(pathToFileURL(join(ROOT, 'js', 'days.js')).href);
const { initSketch } = await import(pathToFileURL(join(ROOT, 'js', 'sketch.js')).href);

/* ---------- 待办 ---------- */
console.log('待办清单');
await initTodo();
check('初始显示空状态', !$('#todoEmpty').hidden && $$('.todo-item').length === 0);

$('#todoInput').value = '买牛奶';
submit('#todoForm');
await waitFor('待办出现', () => $$('.todo-item').length === 1);
check('添加一条待办并出现在列表', $('.todo-item .todo-label').textContent === '买牛奶');
check('统计显示“还剩 1 件 · 已完成 0 件”', $('#todoSummary').textContent === '还剩 1 件 · 已完成 0 件');
check('一条都没完成时不显示“清除已完成”', $('#todoClearDone').hidden);

$('#todoInput').value = '交电费';
submit('#todoForm');
await waitFor('第二条待办出现', () => $$('.todo-item').length === 2);

$('.todo-item .todo-check').click();
await waitFor('有一条被标记完成', () => $$('.todo-item.is-done').length === 1);
check('勾选后统计变为“还剩 1 件 · 已完成 1 件”', $('#todoSummary').textContent === '还剩 1 件 · 已完成 1 件');
check('出现“清除已完成”按钮', !$('#todoClearDone').hidden);
check('已完成的那条排到最后（“交电费”）', $$('.todo-item')[1].classList.contains('is-done') && $$('.todo-item')[1].querySelector('.todo-label').textContent === '交电费');

// 置顶
const pinBtn = $$('.todo-item').find((el) => !el.classList.contains('is-done')).querySelector('[data-act="pin"]');
pinBtn.click();
await waitFor('置顶生效', () => $('.todo-item').classList.contains('is-pinned'));
check('置顶后未完成的排到最前面', $$('.todo-item')[0].classList.contains('is-pinned') && $$('.todo-item')[0].querySelector('.todo-label').textContent === '买牛奶');

// 清除已完成（确认弹窗）
$('#todoClearDone').click();
await waitFor('确认弹窗出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('已完成被清除', () => $$('.todo-item').length === 1);
check('清除后只剩未完成的那条', $('.todo-item .todo-label').textContent === '买牛奶');

/* ---------- 记账本 ---------- */
console.log('记账本');
check('金额格式化：123456 分 → ¥1,234.56', fmtMoney(123456) === '¥1,234.56');
check('金额格式化：负数', fmtMoney(-50) === '-¥0.50');
check('parseAmount("12.5") = 1250', parseAmount('12.5') === 1250);
check('parseAmount("1,234.5") = 123450', parseAmount('1,234.5') === 123450);
check('parseAmount("0") 不合法', parseAmount('0') === null);
check('parseAmount("12.345") 不合法（超过两位小数）', parseAmount('12.345') === null);
check('parseAmount("abc") 不合法', parseAmount('abc') === null);

await initLedger();
check('日期默认是今天', $('#ledgerDate').value === today);
check('支出有 8 个分类，默认选中“餐饮”', $$('#ledgerCats .cat-chip').length === 8 && $('#ledgerCats .cat-chip.is-active').textContent === '餐饮');
check('初始显示空状态并提示当前月份', !$('#ledgerEmpty').hidden && $('#ledgerEmptyText').textContent.includes('还没有账目'));

$('#ledgerAmount').value = 'abc';
submit('#ledgerForm');
await waitFor('金额错误提示出现', () => !$('#ledgerError').hidden);
check('金额不合法时给出提示且不记账', $$('.ledger-item').length === 0 && $('#ledgerError').textContent.includes('金额'));

$('#ledgerAmount').value = '12.5';
$('#ledgerNote').value = '午饭';
submit('#ledgerForm');
await waitFor('账目出现', () => $$('.ledger-item').length === 1);
check('支出显示为 −¥12.50，备注和分类正确', $('.ledger-val').textContent === '−¥12.50' && $('.ledger-note').textContent === '午饭' && $('.cat-tag').textContent === '餐饮');
check('统计：支出 ¥12.50、收入 ¥0.00、结余 -¥12.50', $('#ledgerOut').textContent === '¥12.50' && $('#ledgerIn').textContent === '¥0.00' && $('#ledgerNet').textContent === '-¥12.50');
check('结余为负时加 is-neg 样式', $('#ledgerNet').classList.contains('is-neg'));

// 切到收入，选分类
$$('#ledgerType [data-type]').find((b) => b.dataset.type === 'income').click();
await waitFor('切换到收入', () => $('#ledgerType [data-type="income"]').classList.contains('is-active'));
check('切到收入后分类变为 6 个，默认“工资”', $$('#ledgerCats .cat-chip').length === 6 && $('#ledgerCats .cat-chip.is-active').textContent === '工资');
$$('#ledgerCats .cat-chip').find((b) => b.dataset.cat === '红包').click();
$('#ledgerAmount').value = '100';
submit('#ledgerForm');
await waitFor('收入出现', () => $$('.ledger-item').length === 2);
const inRow = $$('.ledger-item').find((el) => el.querySelector('.ledger-val').classList.contains('is-in'));
check('收入显示为 +¥100.00，分类“红包”', inRow && inRow.querySelector('.ledger-val').textContent === '+¥100.00' && inRow.querySelector('.cat-tag').textContent === '红包');
check('统计：支出 ¥12.50、收入 ¥100.00、结余 ¥87.50', $('#ledgerOut').textContent === '¥12.50' && $('#ledgerIn').textContent === '¥100.00' && $('#ledgerNet').textContent === '¥87.50');
check('结余为正时去掉 is-neg 样式', !$('#ledgerNet').classList.contains('is-neg'));

// 删除一笔
$('.ledger-item [data-act="delete"]').click();
await waitFor('删除确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('删除完成', () => $$('.ledger-item').length === 1);
check('删除一笔后剩 1 条', $$('.ledger-item').length === 1);

// 切到上个月：空状态
const curMonthText = $('#ledgerMonth').textContent;
$('#ledgerPrev').click();
await waitFor('月份切换', () => $('#ledgerMonth').textContent !== curMonthText);
check('上个月没有账目时显示空状态和月份提示', !$('#ledgerEmpty').hidden && $('#ledgerEmptyText').textContent === `${$('#ledgerMonth').textContent}还没有账目。`);
$('#ledgerNext').click();
await waitFor('切回本月', () => $('#ledgerMonth').textContent === curMonthText);
check('切回本月后账目重新出现', $$('.ledger-item').length === 1);

/* ---------- 倒数日 / 纪念日 ---------- */
console.log('倒数日 / 纪念日');
const fixedNow = new Date(2026, 11, 27, 15, 30); // 2026-12-27
check('daysFromToday 未来日期返回正数', daysFromToday('2027-01-01', fixedNow) === 5);
check('daysFromToday 今天返回 0', daysFromToday('2026-12-27', fixedNow) === 0);
check('daysFromToday 过去日期返回负数', daysFromToday('2026-12-20', fixedNow) === -7);
check('daysFromToday 跨年计算正确', daysFromToday('2027-12-27', fixedNow) === 365);
check('daysFromToday 非法日期返回 null', daysFromToday('2026-02-30', fixedNow) === null && daysFromToday('', fixedNow) === null);
check('每年重复：过去的日期也返回距离下一次的正数', daysFromToday('2000-03-08', fixedNow, true) === 71);
check('每年重复：今天就是那一天时返回 0', daysFromToday('1990-12-27', fixedNow, true) === 0);
check('每年重复：今年的已过去就数到明年', daysFromToday('2000-12-20', fixedNow, true) === 358);
check('每年重复：2 月 29 日在平年按 2 月 28 日算', daysFromToday('2024-02-29', new Date(2027, 0, 15, 9, 0), true) === 44);
check('每年重复：到了闰年还是 2 月 29 日', daysFromToday('2024-02-29', new Date(2028, 1, 29, 9, 0), true) === 0);
check('每年重复：非法日期仍是 null', daysFromToday('2026-02-30', fixedNow, true) === null);

await initDays();
check('日期默认是今天', $('#dayDate').value === today);
check('初始显示空状态', !$('#daysEmpty').hidden);

$('#dayTitle').value = '   ';
submit('#daysForm');
await waitFor('名称为空提示', () => !$('#daysError').hidden);
check('名称为空时提示且不添加', $$('.day-card').length === 0 && $('#daysError').textContent.includes('名字'));

$('#dayTitle').value = '妈妈生日';
$('#dayDate').value = daysLater(30);
submit('#daysForm');
await waitFor('第一个日子出现', () => $$('.day-card').length === 1);
check('未来的日子显示“30 天后”和“还有 30 天”', $('.day-card').classList.contains('is-future') && $('.day-num strong').textContent === '30' && $('.day-num span').textContent === '天后' && $('.day-sub').textContent === '还有 30 天');

$('#dayTitle').value = '毕业';
$('#dayDate').value = daysLater(-100);
submit('#daysForm');
await waitFor('第二个日子出现', () => $$('.day-card').length === 2);
$('#dayTitle').value = '今天的事';
$('#dayDate').value = today;
submit('#daysForm');
await waitFor('第三个日子出现', () => $$('.day-card').length === 3);

const cards = $$('.day-card');
check('今天的排最前面并标“今天”', cards[0].classList.contains('is-today') && cards[0].querySelector('.day-num span').textContent === '今天');
check('未来的排在过去的之前', cards[1].classList.contains('is-future') && cards[1].querySelector('.day-title').textContent === '妈妈生日');
check('过去的显示“100 天前”', cards[2].classList.contains('is-past') && cards[2].querySelector('.day-num strong').textContent === '100' && cards[2].querySelector('.day-sub').textContent === '已经过去 100 天');
check('日期文字含星期', /星期[日一二三四五六]/.test(cards[1].querySelector('.day-date').textContent));

// 删除
cards[0].querySelector('[data-act="delete"]').click();
await waitFor('删除确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('删除完成', () => $$('.day-card').length === 2);
check('删除后剩 2 个日子', $$('.day-card').length === 2);

// 每年重复（生日、纪念日）
$('#dayTitle').value = '结婚纪念日';
$('#dayDate').value = '2020-01-05';
$('#dayRepeat').checked = true;
submit('#daysForm');
await waitFor('每年重复的日子出现', () => $$('.day-card').length === 3);
const repeatCard = $$('.day-card').find((el) => el.querySelector('.day-title').textContent.includes('结婚纪念日'));
check('勾选“每年重复”后卡片标“每年”且不算已过去', repeatCard && repeatCard.querySelector('.day-repeat') && repeatCard.querySelector('.day-repeat').textContent === '每年' && !repeatCard.classList.contains('is-past'));
check('每年重复的日期显示为“每年1月5日”', repeatCard && repeatCard.querySelector('.day-date').textContent === '每年1月5日');
const repeatSub = repeatCard ? repeatCard.querySelector('.day-sub').textContent : '';
check('每年重复的说明是“还有 N 天”或“就是这一天”', /^还有 \d+ 天$/.test(repeatSub) || repeatSub === '就是这一天');
check('添加后“每年重复”勾选框自动取消', !$('#dayRepeat').checked);
$('#dayTitle').value = '普通日子';
$('#dayDate').value = daysLater(10);
submit('#daysForm');
await waitFor('普通日子出现', () => $$('.day-card').length === 4);
const plainCard = $$('.day-card').find((el) => el.querySelector('.day-title').textContent === '普通日子');
check('不勾选时添加的是普通倒数日（没有“每年”标记，显示星期）', plainCard && !plainCard.querySelector('.day-repeat') && /星期[日一二三四五六]/.test(plainCard.querySelector('.day-date').textContent));

/* ---------- 涂鸦 ---------- */
console.log('涂鸦（jsdom 没有 2D 画布，只验证界面不报错）');
await initSketch();
check('生成 4 个颜色按钮，默认选中第一个', $$('#sketchColors .swatch').length === 4 && $$('#sketchColors .swatch')[0].classList.contains('is-active'));
check('生成 3 个笔粗按钮，默认选中中间那个', $$('#sketchSizes .swatch-dot').length === 3 && $$('#sketchSizes .swatch-dot')[1].classList.contains('is-active'));
check('没有笔画时撤销/清空/保存都不可点', $('#sketchUndo').disabled && $('#sketchClear').disabled && $('#sketchSave').disabled);
check('已保存列表为空时显示空状态', !$('#sketchEmpty').hidden && $$('.sketch-item').length === 0);
$$('#sketchColors .swatch')[2].click();
check('点颜色按钮后选中状态跟着切换', $$('#sketchColors .swatch')[2].classList.contains('is-active') && !$$('#sketchColors .swatch')[0].classList.contains('is-active'));
$$('#sketchSizes .swatch-dot')[2].click();
check('点笔粗按钮后选中状态跟着切换', $$('#sketchSizes .swatch-dot')[2].classList.contains('is-active'));
$('#sketchSave').click();
await sleep(30);
check('没有画布时点保存不会报错，仍是空状态', !$('#sketchEmpty').hidden);

/* ---------- 页面结构 ---------- */
console.log('页面结构');
const tabs = $$('.tab').map((t) => t.dataset.tab);
check('14 个索引签顺序正确', tabs.join(',') === 'notes,todo,record,music,vault,calc,ledger,days,alarm,sketch,shell,ksu,tetris,adventure');
check('页面上有闹钟面板和响铃提醒层', !!$('#panel-alarm') && !!$('#alarmRing') && !!$('#alarmForm') && !!$('#alarmStop'));
check('页面引用的图标全部有定义', $$('use').every((u) => window.document.querySelector(u.getAttribute('href'))));
check('每个索引签都有对应的面板', tabs.every((t) => $(`#panel-${t}`) && $(`#panel-${t}`).getAttribute('aria-labelledby') === `tab-${t}`));
check('每个索引签用到的图标都已定义', tabs.every((t) => $(`#tab-${t} use`).getAttribute('href').slice(1) && window.document.querySelector($(`#tab-${t} use`).getAttribute('href'))));

check('页面没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n新功能测试失败：${failed} 项` : '\n新功能测试全部通过');
process.exitCode = failed ? 1 : 0;
