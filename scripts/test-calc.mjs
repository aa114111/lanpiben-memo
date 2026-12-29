// 计算器测试：解析器（node 直接测）+ 在 jsdom 里点真实按钮。
// 运行：node scripts/test-calc.mjs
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

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
globalThis.window = window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;

const { evaluate, formatNumber, initCalc, press } = await import(pathToFileURL(join(ROOT, 'js', 'calc.js')).href);

/* ---------- 解析器 ---------- */
console.log('算式解析');
check('1+2×3 = 7（先乘除后加减）', evaluate('1+2×3') === 7);
check('(1+2)×3 = 9', evaluate('(1+2)×3') === 9);
check('10÷4 = 2.5', evaluate('10÷4') === 2.5);
check('−5+2 = −3（负数开头）', evaluate('−5+2') === -3);
check('5×−3 = −15（运算符后的负号）', evaluate('5×−3') === -15);
check('50% = 0.5', evaluate('50%') === 0.5);
check('200+10% = 220（百分号按前一个数算）', evaluate('200+10%') === 220);
check('200−10% = 180', evaluate('200−10%') === 180);
check('10%+20% = 0.3', Math.abs(evaluate('10%+20%') - 0.3) < 1e-12);
check('50%×200 = 100', evaluate('50%×200') === 100);
check('(2.5+1.5)×4÷2 = 8', evaluate('(2.5+1.5)×4÷2') === 8);

let err = '';
try { evaluate('1÷0'); } catch (e) { err = e.message; }
check('除以 0 会报错', err === '不能除以 0');
err = '';
try { evaluate('(1+2'); } catch (e) { err = e.message; }
check('括号不配对会报错', err === '括号没有配对');
err = '';
try { evaluate('1+'); } catch (e) { err = e.message; }
check('算式不完整会报错', err.length > 0);

console.log('数字格式化');
check('0.1+0.2 显示为 0.3', formatNumber(evaluate('0.1+0.2')) === '0.3');
check('1÷3 保留 12 位有效数字', formatNumber(evaluate('1÷3')) === '0.333333333333');
check('−0 显示为 0', formatNumber(-0) === '0');
check('大数用科学计数法', formatNumber(1e13) === '1e13');
check('1.5×2 = 3 不带多余小数', formatNumber(evaluate('1.5×2')) === '3');

/* ---------- 界面（真实按钮点击） ---------- */
initCalc();
const $ = (sel) => window.document.querySelector(sel);
const clickKey = (key) => {
  const btn = window.document.querySelector(`[data-key="${key}"]`);
  if (!btn) throw new Error(`找不到按键 ${key}`);
  btn.click();
};
const screen = () => [$('#calcExpr').textContent, $('#calcResult').textContent];

console.log('按键操作');
clickKey('7'); clickKey('×'); clickKey('8');
check('输入 7×8 时实时预览 = 56', screen()[0] === '7×8' && screen()[1] === '= 56');
clickKey('=');
check('按 = 后显示 “7×8 =” 和 56', screen()[0] === '7×8 =' && screen()[1] === '56');
check('算式记录多了 1 条', window.document.querySelectorAll('.calc-history-item').length === 1);
check('记录已存入 localStorage', JSON.parse(window.localStorage.getItem('lanpiben-calc-history'))[0].result === '56');

clickKey('2'); clickKey('0'); clickKey('0'); clickKey('+'); clickKey('1'); clickKey('0');
clickKey('%'); clickKey('=');
check('200 + 10% = 220', screen()[1] === '220');

clickKey('9'); clickKey('÷'); clickKey('0'); clickKey('=');
check('9÷0 显示错误提示', screen()[1] === '不能除以 0' && $('#calcResult').classList.contains('is-error'));
clickKey('C');
check('按 C 后清空为 0', screen()[0] === '0' && screen()[1] === '');

press('1'); press('2'); press('⌫');
check('退格删掉最后一位', screen()[0] === '1');
press('C'); press('0'); press('0'); press('5');
check('前导零被替换（005 → 5）', screen()[0] === '5');
press('.'); press('.'); press('5');
check('小数点不会重复输入', screen()[0] === '5.5');
press('C'); press('('); press('1'); press('+'); press('2'); press(')'); press('+'); press('3'); press('=');
check('括号算式 (1+2)+3 = 6', screen()[1] === '6');
press('±');
press('+'); press('5'); press('=');
check('按 ± 后用上一个结果继续算：−6+5 = −1', screen()[1] === '-1');
press('C');

// 点记录填回计算器（最新一条在最上面，找到结果为 56 的那条）
const item56 = Array.from(window.document.querySelectorAll('.calc-history-item')).find((el) => el.textContent.includes('56'));
item56.click();
check('点记录可把结果填回计算器', $('#calcExpr').textContent === '56');
press('C');

// 键盘（键盘只在计算器分区显示时生效）
$('#panel-calc').hidden = false;
const keydown = (key) => window.document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
keydown('4'); keydown('*'); keydown('5'); keydown('Enter');
check('键盘 4 * 5 Enter = 20', screen()[1] === '20');

// 清空记录
clickKey('C');
$('#calcClearHistory').click();
check('清空记录后列表为空、显示空状态', window.document.querySelectorAll('.calc-history-item').length === 0 && !$('#calcEmpty').hidden);

check('页面没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

console.log(failed ? `\n计算器测试失败：${failed} 项` : '\n计算器测试全部通过');
process.exitCode = failed ? 1 : 0;
