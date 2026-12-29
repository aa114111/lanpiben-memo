// 计算器：四则运算、括号、百分号；不调用 eval，自己解析算式。
// 算式记录只存在本机（localStorage），最多保留 20 条。

import { $, esc, toast } from './util.js';

const HISTORY_KEY = 'lanpiben-calc-history';
const MAX_HISTORY = 20;
const OPS = ['+', '−', '×', '÷'];

let expr = '';      // 正在输入的算式（显示字符：× ÷ −）
let done = null;    // 刚按完 =：{ text, result }
let history = [];   // [{ expr, result }]

/* ============================================================
   算式解析：expr := term (('+'|'−') term)*
             term := unary (('×'|'÷') unary)*
             unary := ('+'|'−') unary | postfix
             postfix := primary ('%')*
             primary := number | '(' expr ')'
   百分号按手机计算器的习惯：用于加减时是“前一个数的百分之几”
   （200 + 10% = 220，200 − 10% = 180），单独出现或乘除时就是除以 100。
   ============================================================ */

export function evaluate(input) {
  const src = String(input || '')
    .replace(/\s+/g, '')
    .replace(/-/g, '−')
    .replace(/\*/g, '×')
    .replace(/\//g, '÷');
  if (!src) throw new Error('算式是空的');
  let pos = 0;
  const peek = () => src[pos];

  function parsePrimary() {
    if (peek() === '(') {
      pos++;
      const v = parseExpr();
      if (peek() !== ')') throw new Error('括号没有配对');
      pos++;
      return v;
    }
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(pos));
    if (!m) throw new Error('算式不完整');
    pos += m[0].length;
    return Number(m[0]);
  }

  // 返回值 { value, pct }：pct 非空表示这一段是“X%”形式（X 本身）
  function parsePostfix() {
    const base = parsePrimary();
    if (peek() !== '%') return { value: base, pct: null };
    let v = base;
    while (peek() === '%') {
      pos++;
      v /= 100;
    }
    return { value: v, pct: base };
  }

  function parseUnary() {
    if (peek() === '−') {
      pos++;
      const u = parseUnary();
      return { value: -u.value, pct: u.pct === null ? null : -u.pct };
    }
    if (peek() === '+') {
      pos++;
      return parseUnary();
    }
    return parsePostfix();
  }

  function parseTerm() {
    const first = parseUnary();
    let v = first.value;
    let pct = first.pct;
    while (peek() === '×' || peek() === '÷') {
      const op = src[pos++];
      const rhs = parseUnary().value;
      pct = null;
      if (op === '×') {
        v *= rhs;
      } else {
        if (rhs === 0) throw new Error('不能除以 0');
        v /= rhs;
      }
    }
    return { value: v, pct };
  }

  function parseExpr() {
    const first = parseTerm();
    let v = first.value;
    let leftWasPct = first.pct !== null;
    while (peek() === '+' || peek() === '−') {
      const op = src[pos++];
      const t = parseTerm();
      let rhs = t.value;
      if (t.pct !== null && !leftWasPct) rhs = (v * t.pct) / 100;
      v = op === '+' ? v + rhs : v - rhs;
      leftWasPct = false;
    }
    return v;
  }

  const value = parseExpr();
  if (pos < src.length) throw new Error('算式有误');
  if (!Number.isFinite(value)) throw new Error('结果超出范围');
  return value;
}

/** 把数字格式化成适合屏幕显示的字符串（消除 0.1+0.2 这类浮点误差） */
export function formatNumber(n) {
  if (!Number.isFinite(n)) return '';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-9) {
    return n.toExponential(8).replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  let s = String(Number(n.toPrecision(12)));
  if (s.includes('e')) s = n.toFixed(10).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function isDigit(ch) { return ch >= '0' && ch <= '9'; }

/** 算式是否“完整到可以预览结果”：括号配对、不以运算符或 '(' 结尾 */
function isComplete(s) {
  if (!s) return false;
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth < 0) return false; }
  }
  if (depth !== 0) return false;
  const last = s[s.length - 1];
  return !OPS.includes(last) && last !== '(' && last !== '.';
}

/** 末尾正在输入的数字的起始下标（没有则返回 -1） */
function trailingNumberStart(s) {
  const m = /(\d+\.?\d*|\.\d+)$/.exec(s);
  return m ? s.length - m[0].length : -1;
}

/* ============================================================
   按键处理
   ============================================================ */

export function press(key) {
  if (done) {
    // 刚算完：按数字/左括号开始新算式；按运算符接着上一个结果算；按退格/C 清空
    if (key === '±') {
      // 对结果取相反数，继续放在算式里
      const r = done.result;
      expr = r.startsWith('-') ? r.slice(1).replace(/-/g, '−') : '−' + r.replace(/-/g, '−');
      done = null;
      render();
      return;
    }
    if (isDigit(key) || key === '.' || key === '(') {
      expr = '';
      done = null;
    } else if (OPS.includes(key) || key === '%') {
      expr = done.result.replace(/-/g, '−');
      done = null;
    } else if (key === '⌫' || key === 'C') {
      expr = '';
      done = null;
      render();
      return;
    } else {
      return; // ')' 或 '=' 直接忽略
    }
  }

  const last = expr[expr.length - 1] || '';
  const before = expr[expr.length - 2] || '';

  if (isDigit(key)) {
    if (last === ')' || last === '%') {
      expr += '×' + key;
    } else if (trailingNumberStart(expr) >= 0 && /^0+(?:\.|$)/.test(expr.slice(trailingNumberStart(expr)))) {
      // 避免出现 007 这样的前导零：把“0”换成新数字（保留 0.）
      const start = trailingNumberStart(expr);
      if (expr.slice(start) === '0') expr = expr.slice(0, start) + key;
      else expr += key;
    } else {
      expr += key;
    }
  } else if (key === '.') {
    const start = trailingNumberStart(expr);
    if (start >= 0) {
      if (!expr.slice(start).includes('.')) expr += '.';
    } else if (last === ')' || last === '%') {
      expr += '×0.';
    } else {
      expr += '0.';
    }
  } else if (key === '(') {
    if (last && (isDigit(last) || last === ')' || last === '%')) expr += '×(';
    else expr += '(';
  } else if (key === ')') {
    const opens = (expr.match(/\(/g) || []).length;
    const closes = (expr.match(/\)/g) || []).length;
    if (opens > closes && (isDigit(last) || last === ')' || last === '%')) expr += ')';
  } else if (key === '%') {
    if (isDigit(last) || last === ')' || last === '%') expr += '%';
  } else if (key === '±') {
    const start = trailingNumberStart(expr);
    if (start >= 0) {
      const unaryMinus = start > 0 && expr[start - 1] === '−'
        && (start - 1 === 0 || OPS.includes(expr[start - 2]) || expr[start - 2] === '(');
      if (unaryMinus) {
        expr = expr.slice(0, start - 1) + expr.slice(start);
      } else {
        expr = expr.slice(0, start) + '−' + expr.slice(start);
      }
    }
  } else if (OPS.includes(key)) {
    if (!expr) {
      if (key === '−') expr = '−'; // 允许负数开头
    } else if (last === '(') {
      if (key === '−') expr += '−';
    } else if (OPS.includes(last)) {
      const unaryTrailing = last === '−' && (expr.length === 1 || before === '(');
      if (unaryTrailing) {
        if (key === '−') expr = expr.slice(0, -1); // 再按一次 − 取消负号
      } else {
        expr = expr.slice(0, -1) + key; // 连续按运算符时替换上一个
      }
    } else {
      expr += key;
    }
  } else if (key === '⌫') {
    expr = expr.slice(0, -1);
  } else if (key === 'C') {
    expr = '';
  } else if (key === '=') {
    if (!expr) return;
    let value;
    try {
      value = evaluate(expr);
    } catch (err) {
      render(err.message);
      return;
    }
    const result = formatNumber(value);
    history.unshift({ expr, result });
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    saveHistory();
    done = { text: `${expr} =`, result };
    expr = '';
    renderHistory();
  }
  render();
}

/* ============================================================
   渲染与记录
   ============================================================ */

function render(errorText = '') {
  const exprEl = $('#calcExpr');
  const resultEl = $('#calcResult');
  if (!exprEl || !resultEl) return;
  resultEl.classList.remove('is-error');

  if (done) {
    exprEl.textContent = done.text;
    resultEl.textContent = done.result;
    return;
  }
  exprEl.textContent = expr || '0';
  if (errorText) {
    resultEl.textContent = errorText;
    resultEl.classList.add('is-error');
    return;
  }
  if (isComplete(expr)) {
    try {
      resultEl.textContent = `= ${formatNumber(evaluate(expr))}`;
    } catch (_) {
      resultEl.textContent = '';
    }
  } else {
    resultEl.textContent = '';
  }
}

function renderHistory() {
  const listEl = $('#calcHistory');
  const emptyEl = $('#calcEmpty');
  if (!listEl) return;
  const countEl = $('#calcCount');
  if (countEl) countEl.textContent = history.length ? `${history.length} 条` : '';
  const clearBtn = $('#calcClearHistory');
  if (clearBtn) clearBtn.hidden = !history.length;
  if (!history.length) {
    listEl.innerHTML = '';
    if (emptyEl) emptyEl.hidden = false;
    return;
  }
  if (emptyEl) emptyEl.hidden = true;
  listEl.innerHTML = history.map((h, i) => `<button class="calc-history-item" type="button" data-index="${i}" title="点一下把这条算式填回计算器">
      <span class="calc-history-expr">${esc(h.expr)} =</span>
      <span class="calc-history-result">${esc(h.result)}</span>
    </button>`).join('');
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    history = Array.isArray(arr)
      ? arr.filter((h) => h && typeof h.expr === 'string' && typeof h.result === 'string').slice(0, MAX_HISTORY)
      : [];
  } catch (_) {
    history = [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (_) { /* 隐私模式或存储已满：只保留内存里的记录 */ }
}

const KEYMAP = {
  '*': '×', x: '×', X: '×',
  '/': '÷',
  '-': '−',
  '+': '+',
  '.': '.',
  ',': '.',
  '(': '(',
  ')': ')',
  '%': '%',
  '=': '=',
  Enter: '=',
  Backspace: '⌫',
  Delete: 'C',
  Escape: 'C',
};

function onKeydown(e) {
  const panel = $('#panel-calc');
  if (!panel || panel.hidden) return;
  // 弹窗/编辑页打开时不抢键盘
  if (['#editor', '#entryEditor', '#dialog', '#renameDialog'].some((sel) => {
    const el = $(sel);
    return el && !el.hidden;
  })) return;
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  let key = null;
  if (/^[0-9]$/.test(e.key)) key = e.key;
  else if (e.key === 'c' || e.key === 'C') key = 'C';
  else if (KEYMAP[e.key]) key = KEYMAP[e.key];
  if (!key) return;
  e.preventDefault();
  press(key);
}

export function initCalc() {
  const keysEl = $('#calcKeys');
  const toolsEl = $('#calcTools');
  if (!keysEl) return;

  const onClick = (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn) return;
    press(btn.dataset.key);
  };
  keysEl.addEventListener('click', onClick);
  if (toolsEl) toolsEl.addEventListener('click', onClick);

  const historyEl = $('#calcHistory');
  if (historyEl) {
    historyEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.calc-history-item');
      if (!btn) return;
      const item = history[Number(btn.dataset.index)];
      if (!item) return;
      expr = item.result.replace(/-/g, '−');
      done = null;
      render();
    });
  }

  const clearBtn = $('#calcClearHistory');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!history.length) return;
      history = [];
      saveHistory();
      renderHistory();
      toast('算式记录已清空');
    });
  }

  document.addEventListener('keydown', onKeydown);

  loadHistory();
  renderHistory();
  render();
}
