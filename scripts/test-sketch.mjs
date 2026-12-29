// 涂鸦页测试：jsdom 没有真正的 2D 画布，这里用假的绘图上下文记录每一步绘制，
// 验证指针事件 → 笔画 → 撤销 / 保存（铺纸底色 PNG）/ 导出 / 删除 的完整流程。
// 运行：node scripts/test-sketch.mjs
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
const clickOk = () => $('#dialogOk').click();

/* ---------- 假的 2D 绘图上下文 ---------- */
const ctxByCanvas = new Map();
function getMockCtx(canvas) {
  if (ctxByCanvas.has(canvas)) return ctxByCanvas.get(canvas);
  const ops = [];
  const ctx = {
    ops,
    strokeStyle: '', fillStyle: '', lineWidth: 1, lineCap: '', lineJoin: '',
    beginPath() { ops.push(['beginPath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    quadraticCurveTo(a, b, c, d) { ops.push(['quad', a, b, c, d]); },
    arc(x, y, r) { ops.push(['arc', x, y, r]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
    fill() { ops.push(['fill', this.fillStyle]); },
    clearRect(x, y, w, h) { ops.push(['clearRect', x, y, w, h]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
    drawImage(src) { ops.push(['drawImage', src]); },
  };
  ctxByCanvas.set(canvas, ctx);
  return ctx;
}
window.HTMLCanvasElement.prototype.getContext = function (type) { return type === '2d' ? getMockCtx(this) : null; };
window.HTMLCanvasElement.prototype.toBlob = function (cb, type) {
  setTimeout(() => cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: type || 'image/png' })), 0);
};

window.scrollTo = () => {};
window.indexedDB = indexedDB;
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
// 浏览器里 navigator 一定存在；模块在 Node 里跑时要用 jsdom 的 navigator（Node 20 没有全局 navigator）
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;
globalThis.URL.createObjectURL = () => 'blob:mock';
globalThis.URL.revokeObjectURL = () => {};

const canvas = $('#sketchCanvas');
const RECT = { left: 0, top: 0, width: 300, height: 225, right: 300, bottom: 225 };
canvas.getBoundingClientRect = () => RECT;

const db = await import(pathToFileURL(join(ROOT, 'js', 'db.js')).href);
const { initSketch } = await import(pathToFileURL(join(ROOT, 'js', 'sketch.js')).href);

const pe = (type, x, y) => canvas.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
const ctx = () => canvas.getContext('2d');
const ops = () => ctx().ops;
const count = (name) => ops().filter((o) => o[0] === name).length;
// 最后一次重画（最后一个 clearRect 之后）的绘制操作：画布上真正留下来的内容
const finalFrame = () => {
  const list = ops();
  let idx = -1;
  list.forEach((o, i) => { if (o[0] === 'clearRect') idx = i; });
  return idx >= 0 ? list.slice(idx) : list;
};
const frameCount = (name) => finalFrame().filter((o) => o[0] === name).length;

/* ---------- 初始化 ---------- */
console.log('画布初始化');
await initSketch();
check('画布按 4:3 的显示尺寸 × 像素比设置（300×225）', canvas.width === 300 && canvas.height === 225);
check('初始没有笔画：撤销/清空/保存都不可点', $('#sketchUndo').disabled && $('#sketchClear').disabled && $('#sketchSave').disabled);

// 选蓝色、最粗的笔
$$('#sketchColors .swatch')[1].click();
$$('#sketchSizes .swatch-dot')[2].click();
check('选好颜色和笔粗', $$('#sketchColors .swatch')[1].classList.contains('is-active') && $$('#sketchSizes .swatch-dot')[2].classList.contains('is-active'));

/* ---------- 画一笔（含多指干扰） ---------- */
console.log('手指绘画');
ops().length = 0;
pe('pointerdown', 30, 45);       // (0.1, 0.2)
pe('pointerdown', 240, 30);      // 第二根手指：应被忽略
pe('pointermove', 150, 112.5);   // (0.5, 0.5)
pe('pointermove', 270, 180);     // (0.9, 0.8)
pe('pointerup', 270, 180);

const clearIdx = ops().map((o) => o[0]).lastIndexOf('clearRect');
const frame = clearIdx >= 0 ? ops().slice(clearIdx) : ops();
check('抬笔后重画了这一笔（先清屏再画）', frame[0] && frame[0][0] === 'clearRect');
check('落笔点是第一根手指的位置（没被第二根手指打断）', frame.some((o) => o[0] === 'moveTo' && Math.abs(o[1] - 30) < 0.01 && Math.abs(o[2] - 45) < 0.01));
check('中间点用二次曲线连顺滑', frame.some((o) => o[0] === 'quad'));
check('笔画终点是抬笔前最后一个位置', frame.filter((o) => o[0] === 'lineTo').pop().slice(1).map((n) => Math.round(n)).join(',') === '270,180');
const strokeOp = frame.find((o) => o[0] === 'stroke');
check('用的是选中的蓝色', strokeOp && strokeOp[1] === '#23409a');
check('笔粗按画布像素换算（11px）', strokeOp && strokeOp[2] === 11);
check('画完后撤销/清空/保存变为可点，且画布上只留下这一笔', !$('#sketchUndo').disabled && !$('#sketchClear').disabled && !$('#sketchSave').disabled && frameCount('stroke') === 1 && frameCount('arc') === 0);

/* ---------- 点一下 = 画一个圆点 ---------- */
console.log('点按与撤销');
ops().length = 0;
pe('pointerdown', 60, 90);
pe('pointerup', 60, 90);
check('只点一下会画出一个实心圆点（加上之前那一笔，画布上共 1 圆点 + 1 笔）', frameCount('arc') === 1 && frameCount('fill') === 1 && frameCount('stroke') === 1);
const arcOp = ops().find((o) => o[0] === 'arc');
check('圆点位置和半径正确（半径 = 笔粗的一半）', arcOp && Math.abs(arcOp[1] - 60) < 0.01 && Math.abs(arcOp[2] - 90) < 0.01 && Math.abs(arcOp[3] - 5.5) < 0.01);
check('圆点颜色是选中的蓝色', ops().find((o) => o[0] === 'fill')[1] === '#23409a');

ops().length = 0;
$('#sketchUndo').click();
check('撤销后只剩第一笔（没有圆点）', count('stroke') === 1 && count('arc') === 0 && count('fill') === 0);

/* ---------- 保存 ---------- */
console.log('保存涂鸦');
ops().length = 0;
$('#sketchSave').click();
await waitFor('涂鸦出现在已保存列表', () => $$('.sketch-item').length === 1);
check('保存后画布清空、三个按钮又变灰', $('#sketchUndo').disabled && $('#sketchClear').disabled && $('#sketchSave').disabled && count('stroke') === 0);

const saved = await db.all('sketches');
check('已存入 IndexedDB（sketches）', saved.length === 1 && saved[0].mime === 'image/png' && saved[0].size === 4 && saved[0].width === 300 && saved[0].height === 225);
check('名称不含冒号等文件名非法字符', saved[0].name.startsWith('涂鸦 ') && !/[:\\/*?"<>|]/.test(saved[0].name));
check('列表里显示缩略图和名称', $('.sketch-thumb') && $('.sketch-thumb').getAttribute('src') === 'blob:mock' && $('.sketch-name').textContent === saved[0].name);
check('空状态被隐藏', $('#sketchEmpty').hidden);

// 导出用的那张图：先铺纸底色，再把画布画上去
const outCanvas = [...ctxByCanvas.keys()].find((c) => c !== canvas && ctxByCanvas.get(c).ops.length > 0);
const outOps = outCanvas ? ctxByCanvas.get(outCanvas).ops : [];
check('导出图片前铺了纸底色 #fffdf6', outOps.some((o) => o[0] === 'fillRect' && o[5] === '#fffdf6' && o[3] === 300 && o[4] === 225));
check('导出图片包含画布内容', outOps.some((o) => o[0] === 'drawImage' && o[1] === canvas));

/* ---------- 导出 / 删除 ---------- */
console.log('导出与删除');
$('.sketch-item [data-act="export"]').click();
await waitFor('导出提示出现', () => $('#toasts').textContent.includes('已导出图片'));
check('点导出后浏览器里走下载并提示“已导出图片”', $('#toasts').textContent.includes('已导出图片'));

$('.sketch-item [data-act="delete"]').click();
await waitFor('删除确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('删除完成', () => $$('.sketch-item').length === 0);
check('删除后列表为空并显示空状态', $$('.sketch-item').length === 0 && !$('#sketchEmpty').hidden && (await db.all('sketches')).length === 0);

/* ---------- 清空按钮 ---------- */
console.log('清空画板');
pe('pointerdown', 30, 45);
pe('pointermove', 90, 90);
pe('pointerup', 90, 90);
$('#sketchClear').click();
await waitFor('清空确认出现', () => !$('#dialog').hidden);
$('#dialogCancel').click();
check('点“取消”不会清空', !$('#sketchUndo').disabled);
$('#sketchClear').click();
await waitFor('清空确认出现', () => !$('#dialog').hidden);
clickOk();
await waitFor('清空完成', () => $('#sketchUndo').disabled);
check('确认后清空，按钮变灰', $('#sketchUndo').disabled && $('#sketchClear').disabled && $('#sketchSave').disabled);

check('页面没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n涂鸦测试失败：${failed} 项` : '\n涂鸦测试全部通过');
process.exit(failed ? 1 : 0);
