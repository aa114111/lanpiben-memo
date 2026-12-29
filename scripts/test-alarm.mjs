// 闹钟测试：纯函数（时间计算 / 重复说明）+ jsdom 里的真实界面 + 到点响铃、稍后提醒、错过不补响。
// 运行：node scripts/test-alarm.mjs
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
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;

const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const submit = (sel) => $(sel).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
const clickOk = () => $('#dialogOk').click();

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

const db = await import(pathToFileURL(join(ROOT, 'js', 'db.js')).href);
const { parseHM, nextOccurrence, repeatText, nextText, initAlarm, tick, ringingState, SNOOZE_MS } =
  await import(pathToFileURL(join(ROOT, 'js', 'alarm.js')).href);

/* ---------- 纯函数 ---------- */
console.log('时间解析');
check("parseHM('07:05') → 7 点 5 分", parseHM('07:05').h === 7 && parseHM('07:05').min === 5);
check("parseHM('23:59') 合法", parseHM('23:59').h === 23 && parseHM('23:59').min === 59);
check("parseHM('24:00') 不合法", parseHM('24:00') === null);
check("parseHM('12:60') 不合法", parseHM('12:60') === null);
check("parseHM('7:5') 不合法（分钟要两位）", parseHM('7:5') === null);
check('parseHM 空值不合法', parseHM('') === null && parseHM(null) === null);

console.log('下一次响铃时间');
const fixed = new Date(2026, 11, 27, 10, 0, 0, 0); // 2026-12-27（周日）10:00
const nowMs = fixed.getTime();
const at = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi, 0, 0).getTime();
check('基准日 2026-12-27 是周日', fixed.getDay() === 0);
check("仅一次 '11:30' → 今天 11:30", nextOccurrence('11:30', [], nowMs) === at(2026, 11, 27, 11, 30));
check("仅一次 '09:00'（已过）→ 明天 09:00", nextOccurrence('09:00', [], nowMs) === at(2026, 11, 28, 9, 0));
check("正好是当前这一分钟 '10:00' → 明天 10:00（不立刻响）", nextOccurrence('10:00', [], nowMs) === at(2026, 11, 28, 10, 0));
check("只响周一 '08:00' → 明天（周一）08:00", nextOccurrence('08:00', [1], nowMs) === at(2026, 11, 28, 8, 0));
check("只响周日 '08:00'（今天已过）→ 下周日 08:00", nextOccurrence('08:00', [0], nowMs) === at(2027, 0, 3, 8, 0));
check("周末 '08:00' → 下周六 08:00", nextOccurrence('08:00', [0, 6], nowMs) === at(2027, 0, 2, 8, 0));
check("工作日 '10:30'（今天是周日）→ 周一 10:30", nextOccurrence('10:30', [1, 2, 3, 4, 5], nowMs) === at(2026, 11, 28, 10, 30));
check('时间不合法返回 0', nextOccurrence('25:00', [], nowMs) === 0);

console.log('重复方式说明');
check('[] → 仅一次', repeatText([]) === '仅一次');
check('七天 → 每天', repeatText([0, 1, 2, 3, 4, 5, 6]) === '每天');
check('周一到周五 → 工作日', repeatText([1, 2, 3, 4, 5]) === '工作日');
check('周六周日 → 周末', repeatText([0, 6]) === '周末');
check('周一、周三 → 周一、周三', repeatText([3, 1]) === '周一、周三');
check('周日/周一/周六 按周一到周日排序', repeatText([0, 6, 1]) === '周一、周六、周日');

console.log('下一次响铃说明');
check('今天', nextText(at(2026, 11, 27, 15, 0), nowMs) === '今天 15:00 响');
check('明天', nextText(at(2026, 11, 28, 7, 5), nowMs) === '明天 07:05 响');
check('后天', nextText(at(2026, 11, 29, 7, 5), nowMs) === '后天 07:05 响');
check('一周内报星期', nextText(at(2026, 11, 30, 7, 5), nowMs) === '周三 07:05 响');
check('超过一周报日期', nextText(at(2027, 0, 5, 7, 5), nowMs) === '1月5日 07:05 响');
check('没有下一次时为空', nextText(0, nowMs) === '');

/* ---------- 界面 + 响铃 ---------- */
console.log('到点响铃');
const realNow = Date.now();
await db.put('alarms', {
  id: 'due1', time: '07:00', label: '该吃药了', days: [], enabled: true, createdAt: realNow, nextAt: realNow + 1200,
});
await initAlarm();

check('启动后显示 7 个星期按钮（一到日）', $$('#alarmDays .day-chip').length === 7 && $$('#alarmDays .day-chip').map((b) => b.textContent).join('') === '一二三四五六日');
check('默认选中“每天”', $$('#alarmDays .day-chip.is-active').length === 7 && $('#alarmPresets [data-preset="all"]').classList.contains('is-active'));
check('启动时已过点的闹钟不会补响', $('#alarmRing').hidden && ringingState() === null);
check('列表里有 1 个闹钟，计数为“1 个”', $$('.alarm-item').length === 1 && $('#alarmCount').textContent === '1 个');

await waitFor('闹钟响铃', () => !$('#alarmRing').hidden, 5000);
check('到点弹出响铃提醒层', !$('#alarmRing').hidden && $('#alarmRingTime').textContent === '07:00' && $('#alarmRingLabel').textContent === '该吃药了');
check('ringingState 指向正在响的闹钟', ringingState() && ringingState().id === 'due1');
check('列表里该闹钟标成“正在响…”', $('.alarm-item').classList.contains('is-ringing') && $('.alarm-next').textContent === '正在响…');
const dueAfterFire = await db.get('alarms', 'due1');
check('“仅一次”的闹钟响过后自动关闭并入库', dueAfterFire && dueAfterFire.enabled === false && dueAfterFire.nextAt === 0);

// 稍后提醒
$('#alarmSnooze').click();
check('点“再响 5 分钟”后提醒层消失', $('#alarmRing').hidden && ringingState() === null);
check('列表里显示稍后提醒的时间', $('.alarm-next').textContent.startsWith('稍后提醒：') && $('.alarm-next').textContent.endsWith('响'));
tick(Date.now() + SNOOZE_MS + 500); // 模拟 5 分钟后
check('5 分钟后再次响铃', !$('#alarmRing').hidden && ringingState() && ringingState().id === 'due1');
$('#alarmStop').click();
check('点“关闭闹钟”后停止响铃', $('#alarmRing').hidden && ringingState() === null);
check('关闭后列表显示“已关闭”', $('.alarm-item').classList.contains('is-off') && $('.alarm-next').textContent === '已关闭');

console.log('添加闹钟');
const hm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const workTime = hm(Date.now() + 2 * 3600 * 1000);   // 约 2 小时后
const onceTime = hm(Date.now() + 90 * 60 * 1000);    // 约 1.5 小时后

// 没选时间
$('#alarmTime').value = '';
submit('#alarmForm');
await waitFor('时间错误提示', () => !$('#alarmError').hidden);
check('没选时间时提示且不添加', $('#alarmError').textContent.includes('时间') && $$('.alarm-item').length === 1);

// 快捷重复：工作日
$('#alarmPresets [data-preset="work"]').click();
check('点“工作日”后只选中周一到周五', $$('#alarmDays .day-chip.is-active').map((b) => b.textContent).join('') === '一二三四五' && $('#alarmPresets [data-preset="work"]').classList.contains('is-active') && !$('#alarmPresets [data-preset="all"]').classList.contains('is-active'));

// 单独点掉周五，再点回
$('#alarmDays [data-day="5"]').click();
check('点星期按钮可以单独取消', $$('#alarmDays .day-chip.is-active').length === 4 && !$('#alarmPresets [data-preset="work"]').classList.contains('is-active'));
$('#alarmDays [data-day="5"]').click();
check('再点一次恢复为工作日', $$('#alarmDays .day-chip.is-active').length === 5 && $('#alarmPresets [data-preset="work"]').classList.contains('is-active'));

$('#alarmTime').value = workTime;
$('#alarmLabel').value = '起床';
submit('#alarmForm');
await waitFor('新闹钟出现', () => $$('.alarm-item').length === 2);
const first = $$('.alarm-item')[0];
check('新闹钟按时间排好，显示时间、名称和重复方式', first.querySelector('.alarm-time').textContent === workTime && first.querySelector('.alarm-desc').textContent === '起床 · 工作日');
check('新闹钟显示下一次响铃说明', first.querySelector('.alarm-next').textContent.endsWith(`${workTime} 响`));
check('新闹钟默认打开（开关为开）', first.querySelector('.switch').getAttribute('aria-checked') === 'true' && !first.classList.contains('is-off'));
check('添加后名称输入框被清空、错误提示消失', $('#alarmLabel').value === '' && $('#alarmError').hidden);
check('计数变为“2 个”', $('#alarmCount').textContent === '2 个');

// 开关
first.querySelector('[data-act="toggle"]').click();
await waitFor('开关关闭', () => $('.alarm-item .switch').getAttribute('aria-checked') === 'false' || $$('.alarm-item')[0].querySelector('.switch').getAttribute('aria-checked') === 'false');
const workItem = () => $$('.alarm-item').find((el) => el.querySelector('.alarm-time').textContent === workTime);
check('关掉后显示“已关闭”，并排到后面', workItem().classList.contains('is-off') && workItem().querySelector('.alarm-next').textContent === '已关闭');
workItem().querySelector('[data-act="toggle"]').click();
await waitFor('开关打开', () => workItem().querySelector('.switch').getAttribute('aria-checked') === 'true');
check('重新打开后又显示下一次响铃时间', workItem().querySelector('.alarm-next').textContent.endsWith(`${workTime} 响`));

// 再添加一个“仅一次”的闹钟
$('#alarmPresets [data-preset="once"]').click();
$('#alarmTime').value = onceTime;
$('#alarmLabel').value = '吃药';
submit('#alarmForm');
await waitFor('第三个闹钟出现', () => $$('.alarm-item').length === 3);
const onceItem = () => $$('.alarm-item').find((el) => el.querySelector('.alarm-time').textContent === onceTime);
check('“仅一次”闹钟没有选中的星期，说明为“吃药 · 仅一次”', $$('#alarmDays .day-chip.is-active').length === 0 && onceItem().querySelector('.alarm-desc').textContent === '吃药 · 仅一次');

console.log('错过不补响');
const rows = await db.all('alarms');
const workRow = rows.find((a) => a.time === workTime);
const onceRow = rows.find((a) => a.time === onceTime);
const later = Math.max(workRow.nextAt, onceRow.nextAt) + 20 * 60 * 1000; // 比两个都晚 20 分钟
tick(later);
await sleep(60);
check('迟到超过 10 分钟不会突然响起来', $('#alarmRing').hidden && ringingState() === null);
const onceAfter = await db.get('alarms', onceRow.id);
const workAfter = await db.get('alarms', workRow.id);
check('错过的“仅一次”闹钟被自动关闭', onceAfter.enabled === false && onceAfter.nextAt === 0);
check('错过的重复闹钟自动排到下一次', workAfter.enabled === true && workAfter.nextAt > later);

console.log('删除闹钟');
workItem().querySelector('[data-act="delete"]').click();
await waitFor('删除确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('删除完成', () => $$('.alarm-item').length === 2);
check('删除后剩 2 个闹钟', $$('.alarm-item').length === 2 && !workItem());
onceItem().querySelector('[data-act="delete"]').click();
await waitFor('删除确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('全部删除完', () => $$('.alarm-item').length === 1);
check('只剩最初那个已关闭的闹钟', $$('.alarm-item').length === 1 && $('.alarm-next').textContent === '已关闭');

check('页面没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n闹钟测试失败：${failed} 项` : '\n闹钟测试全部通过');
process.exit(failed ? 1 : 0); // 模块里有每秒刷新的定时器，直接退出
