// 俄罗斯方块（1.0.4 重做版）：10×20 棋盘、7 种方块、7-bag 随机、3 个预览、暂存（Hold）、
// SRS 踢墙旋转、锁定延迟、连击 / 四连消 / Back-to-Back / T-Spin 加分、消行计分、最高分存本机。
// 前半部分是纯逻辑（不碰 DOM，方便测试），后半部分是界面、键盘/触屏操作和 Canvas 绘制。

import { $ } from './util.js';
import { getMusic, toggleMusic, syncMusicButtons } from './game-music.js';

export const COLS = 10;
export const ROWS = 20;
export const CELL = 30;
export const BOARD_W = COLS * CELL; // 300
export const BOARD_H = ROWS * CELL; // 600
export const NEXT_COUNT = 3; // 预览接下来 3 个方块
export const NEXT_SIZE = 120; // 预览面板宽度
export const PREVIEW_H = 78; // 每个预览格的高度
export const NEXT_H = PREVIEW_H * NEXT_COUNT;
export const BEST_KEY = 'lanpiben.tetris.best';

/** 锁定延迟：方块贴底后最多再等 0.5 秒才固定；期间移动/旋转最多重置 15 次 */
export const LOCK_DELAY = 0.5;
export const MAX_LOCK_RESETS = 15;

/** 每种方块的初始形状（1 表示占格）；旋转时按正方形矩阵整体旋转 */
export const TETROMINOES = {
  I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
  J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
  L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
  O: [[1, 1], [1, 1]],
  S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
  T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
  Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
};
export const PIECE_TYPES = Object.keys(TETROMINOES);
export const PIECE_COLORS = {
  I: '#2fa8c6', J: '#3f63c8', L: '#de8a2e', O: '#e2ae22', S: '#3aa45c', T: '#8a57c6', Z: '#cf4638',
};
/** 一次消除 1 / 2 / 3 / 4 行的基础分（再乘当前等级） */
export const LINE_SCORES = [0, 100, 300, 500, 800];
/** T-Spin 消 1 / 2 / 3 行的基础分；不消行也有 400 分 */
export const TSPIN_SCORES = [400, 800, 1200, 1600];
/** 连击奖励：连续消行时第 n 次连击（从 0 起）每级 +50 × n 分 */
export const COMBO_BONUS = 50;
/** Back-to-Back（连续四连消 / T-Spin）额外 ×1.5 */
export const B2B_MULTIPLIER = 1.5;

/* ---------- SRS 踢墙表（[dx, dy]，dy 向下为正，已把标准表的 y 向上换算成屏幕坐标） ----------
   键是「旋转前状态 → 旋转后状态」，状态 0=初始 1=顺时针 90° 2=180° 3=逆时针 90° */
export const KICKS_JLSTZ = {
  '01': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  10: [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  12: [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  21: [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  23: [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  32: [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  30: [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '03': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
};
export const KICKS_I = {
  '01': [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  10: [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  12: [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
  21: [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  23: [[0, 0], [2, 0], [-1, 0], [2, -1], [-1, 2]],
  32: [[0, 0], [-2, 0], [1, 0], [-2, 1], [1, -2]],
  30: [[0, 0], [1, 0], [-2, 0], [1, 2], [-2, -1]],
  '03': [[0, 0], [-1, 0], [2, 0], [-1, -2], [2, 1]],
};

export function emptyBoard() {
  return Array.from({ length: ROWS }, () => Array(COLS).fill(null));
}

/** 正方形矩阵旋转：dir > 0 顺时针，否则逆时针 */
export function rotateMatrix(matrix, dir = 1) {
  const n = matrix.length;
  const out = Array.from({ length: n }, () => Array(n).fill(0));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (dir > 0) out[c][n - 1 - r] = matrix[r][c];
      else out[n - 1 - c][r] = matrix[r][c];
    }
  }
  return out;
}

export function makePiece(type) {
  const matrix = TETROMINOES[type].map((row) => row.slice());
  return { type, matrix, x: Math.floor((COLS - matrix.length) / 2), y: 0, rot: 0 };
}

/** 方块是否与墙壁、底部或已固定方块重叠（棋盘上方的行不检查） */
export function collides(board, piece) {
  const m = piece.matrix;
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m.length; c++) {
      if (!m[r][c]) continue;
      const x = piece.x + c;
      const y = piece.y + r;
      if (x < 0 || x >= COLS || y >= ROWS) return true;
      if (y >= 0 && board[y][x]) return true;
    }
  }
  return false;
}

/** 7-bag：每 7 个方块里每种恰好出现一次，顺序由 state.rng 决定 */
function popFromBag(state) {
  if (!state.bag.length) {
    const bag = PIECE_TYPES.slice();
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(state.rng() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    state.bag = bag;
  }
  return state.bag.pop();
}

function fillQueue(state) {
  if (!Array.isArray(state.queue)) state.queue = [];
  while (state.queue.length < NEXT_COUNT) state.queue.push(popFromBag(state));
}

export function createTetrisState(options = {}) {
  return {
    board: emptyBoard(),
    current: null,
    next: null, // 兼容字段：等于 queue[0]
    queue: [], // 接下来 3 个方块
    hold: null, // 暂存的方块类型
    canHold: true, // 每个方块落地前只能暂存一次
    bag: [],
    score: 0,
    lines: 0,
    level: 1,
    combo: -1, // 连续消行计数（-1 表示当前没有连击）
    b2b: false, // 上一次消行是否属于四连消 / T-Spin
    status: 'idle', // idle | running | paused | over
    dropTimer: 0,
    lockTimer: 0,
    lockResets: 0,
    lastMove: null, // 'move' | 'rotate' | 'gravity' | 'hold' | null（T-Spin 判定用）
    events: [], // 给界面层播音效用：{ type:'lock', cleared, tspin, levelUp } / { type:'over' }
    rng: typeof options.rng === 'function' ? options.rng : Math.random,
  };
}

function pushEvent(state, ev) {
  if (Array.isArray(state.events)) state.events.push(ev);
}

function grounded(state) {
  return !!state.current && collides(state.board, { ...state.current, y: state.current.y + 1 });
}

/** 成功移动 / 旋转后更新锁定延迟与 T-Spin 判定状态 */
function noteAction(state, kind) {
  state.lastMove = kind;
  if (grounded(state)) {
    if (kind !== 'gravity' && (state.lockResets || 0) < MAX_LOCK_RESETS) {
      state.lockTimer = 0;
      state.lockResets = (state.lockResets || 0) + 1;
    }
  } else {
    state.lockTimer = 0;
    state.lockResets = 0;
  }
}

export function spawnPiece(state) {
  fillQueue(state);
  const type = state.queue.shift();
  fillQueue(state);
  state.next = state.queue[0];
  const piece = makePiece(type);
  state.current = piece;
  state.dropTimer = 0;
  state.lockTimer = 0;
  state.lockResets = 0;
  state.canHold = true;
  state.lastMove = null;
  if (collides(state.board, piece)) {
    state.status = 'over';
    pushEvent(state, { type: 'over' });
    return false;
  }
  return true;
}

export function startGame(state) {
  state.board = emptyBoard();
  state.bag = [];
  state.queue = [];
  state.current = null;
  state.next = null;
  state.hold = null;
  state.canHold = true;
  state.score = 0;
  state.lines = 0;
  state.level = 1;
  state.combo = -1;
  state.b2b = false;
  state.dropTimer = 0;
  state.lockTimer = 0;
  state.lockResets = 0;
  state.lastMove = null;
  state.events = [];
  state.status = 'running';
  spawnPiece(state);
  return state;
}

export function tryMove(state, dx, dy) {
  if (state.status !== 'running' || !state.current) return false;
  const moved = { ...state.current, x: state.current.x + dx, y: state.current.y + dy };
  if (collides(state.board, moved)) return false;
  state.current = moved;
  noteAction(state, dy > 0 ? 'gravity' : 'move');
  return true;
}

/** 旋转当前方块（SRS 踢墙）：dir = 1 顺时针，-1 逆时针；贴墙或贴其他方块时按踢墙表尝试挪位 */
export function rotatePiece(state, dir = 1) {
  if (state.status !== 'running' || !state.current) return false;
  const p = state.current;
  if (p.type === 'O') return false;
  const from = ((Number.isInteger(p.rot) ? p.rot : 0) % 4 + 4) % 4;
  const to = ((from + (dir > 0 ? 1 : -1)) % 4 + 4) % 4;
  const matrix = rotateMatrix(p.matrix, dir > 0 ? 1 : -1);
  const table = p.type === 'I' ? KICKS_I : KICKS_JLSTZ;
  const kicks = table[`${from}${to}`] || [[0, 0]];
  for (const [dx, dy] of kicks) {
    const cand = { ...p, matrix, x: p.x + dx, y: p.y + dy, rot: to };
    if (!collides(state.board, cand)) {
      state.current = cand;
      noteAction(state, 'rotate');
      return true;
    }
  }
  return false;
}

/** 暂存（Hold）：把当前方块存起来，换出之前存的方块；每个方块落地前只能存一次 */
export function holdPiece(state) {
  if (state.status !== 'running' || !state.current) return false;
  if (state.canHold === false) return false;
  const curType = state.current.type;
  const prev = state.hold || null;
  state.hold = curType;
  state.canHold = false;
  fillQueue(state);
  let nextType;
  if (prev && TETROMINOES[prev]) {
    nextType = prev;
  } else {
    nextType = state.queue.shift();
    fillQueue(state);
  }
  state.next = state.queue[0] || state.next;
  const piece = makePiece(nextType);
  state.current = piece;
  state.dropTimer = 0;
  state.lockTimer = 0;
  state.lockResets = 0;
  state.lastMove = 'hold';
  if (collides(state.board, piece)) {
    state.status = 'over';
    pushEvent(state, { type: 'over' });
    return false;
  }
  return true;
}

/** 消掉填满的行，返回消掉的行数；上面的行整体下移 */
export function clearFullLines(board) {
  const kept = board.filter((row) => row.some((cell) => !cell));
  const cleared = ROWS - kept.length;
  while (kept.length < ROWS) kept.unshift(Array(COLS).fill(null));
  for (let r = 0; r < ROWS; r++) board[r] = kept[r];
  return cleared;
}

/** T-Spin 判定（三角规则）：T 方块、最后一步是旋转，且 3×3 包围盒四角至少 3 个被墙 / 地面 / 已有方块占据 */
export function isTSpin(state, piece = state.current) {
  if (!piece || piece.type !== 'T') return false;
  if (state.lastMove !== 'rotate') return false;
  const occupied = (x, y) => {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y < 0) return false;
    return !!state.board[y][x];
  };
  const corners = [
    [piece.x, piece.y],
    [piece.x + 2, piece.y],
    [piece.x, piece.y + 2],
    [piece.x + 2, piece.y + 2],
  ];
  let n = 0;
  for (const [x, y] of corners) if (occupied(x, y)) n += 1;
  return n >= 3;
}

/** 固定当前方块 → 消行计分（连击 / 四连消 / Back-to-Back / T-Spin）→ 生成下一个；新方块放不下则游戏结束 */
export function lockPiece(state) {
  const p = state.current;
  if (!p) return 0;
  const tspin = isTSpin(state, p);
  for (let r = 0; r < p.matrix.length; r++) {
    for (let c = 0; c < p.matrix.length; c++) {
      if (!p.matrix[r][c]) continue;
      const x = p.x + c;
      const y = p.y + r;
      // 顶到棋盘上方之外的格子不写入（放不下时由下一次生成判定结束）
      if (y < 0 || y >= ROWS || x < 0 || x >= COLS) continue;
      state.board[y][x] = p.type;
    }
  }
  state.current = null;
  const cleared = clearFullLines(state.board);
  let gained = 0;
  let levelUp = false;
  if (cleared) {
    const level = state.level;
    if (tspin) gained = TSPIN_SCORES[Math.min(cleared, 3)] * level;
    else gained = LINE_SCORES[cleared] * level;
    // Back-to-Back：连续的四连消或 T-Spin（第 2 次起 ×1.5）
    const eligible = cleared === 4 || tspin;
    if (eligible && state.b2b) gained = Math.floor(gained * B2B_MULTIPLIER);
    state.b2b = eligible;
    // 连击：连续消行时第 n 次（combo 从 0 起）额外 +50 × n × 等级
    state.combo = (Number.isInteger(state.combo) ? state.combo : -1) + 1;
    if (state.combo > 0) gained += COMBO_BONUS * state.combo * level;
    state.lines += cleared;
    const nextLevel = Math.floor(state.lines / 10) + 1;
    levelUp = nextLevel > state.level;
    state.level = nextLevel;
  } else {
    state.combo = -1;
    if (tspin) {
      state.b2b = false;
      gained = TSPIN_SCORES[0] * state.level;
    }
  }
  state.score += gained;
  pushEvent(state, { type: 'lock', piece: p.type, cleared, tspin, b2b: state.b2b, combo: state.combo, levelUp, gained });
  spawnPiece(state);
  return cleared;
}

/** 软降：能下移就下移（+1 分），否则立刻固定 */
export function softDrop(state) {
  if (state.status !== 'running' || !state.current) return false;
  if (tryMove(state, 0, 1)) {
    state.score += 1;
    return true;
  }
  lockPiece(state);
  return false;
}

/** 直接落底并固定，每下落一格 +2 分；返回下落格数 */
export function hardDrop(state) {
  if (state.status !== 'running' || !state.current) return 0;
  const p = state.current;
  let dist = 0;
  while (!collides(state.board, { ...p, y: p.y + dist + 1 })) dist++;
  state.current = { ...p, y: p.y + dist };
  state.score += dist * 2;
  lockPiece(state);
  return dist;
}

/** 重力间隔（毫秒）：每级 ×0.84，越来越快，最低 60ms */
export function gravityInterval(level) {
  return Math.max(60, Math.round(800 * Math.pow(0.84, Math.max(1, level) - 1)));
}

/** 重力：累计时间到间隔就让方块下落一格；贴底后进入锁定延迟（LOCK_DELAY），到时间才固定 */
export function stepTetris(state, dt) {
  if (state.status !== 'running' || !state.current || !(dt > 0)) return;
  const interval = gravityInterval(state.level);
  state.dropTimer = Math.min(state.dropTimer + dt, interval);
  let guard = 0;
  while (state.dropTimer >= interval && state.status === 'running' && state.current && guard++ < 40) {
    state.dropTimer -= interval;
    if (!tryMove(state, 0, 1)) break; // 已经落不下去：交给下面的锁定延迟
  }
  if (state.status !== 'running' || !state.current) return;
  if (grounded(state)) {
    state.lockTimer = (state.lockTimer || 0) + dt;
    if (state.lockTimer >= LOCK_DELAY) lockPiece(state);
  } else {
    state.lockTimer = 0;
  }
}

/** 当前方块直接落底后会停在的 y（用来画落点虚影） */
export function ghostY(state) {
  const p = state.current;
  if (!p) return 0;
  let y = p.y;
  while (!collides(state.board, { ...p, y: y + 1 })) y++;
  return y;
}

/** 最上面一行有方块的行号（棋盘为空时返回 ROWS）；用来画危险提示 */
export function stackTop(board) {
  for (let r = 0; r < ROWS; r++) {
    if (board[r].some((cell) => !!cell)) return r;
  }
  return ROWS;
}

/* ============================================================
   绘制
   ============================================================ */

export function drawBlock(ctx, x, y, size, color, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y + 1, size - 2, size - 2);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(x + 1, y + 1, size - 2, Math.max(2, Math.round(size * 0.16)));
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  const bottom = Math.round(size * 0.16);
  ctx.fillRect(x + 1, y + size - 1 - bottom, size - 2, bottom);
  ctx.globalAlpha = 1;
}

export function drawTetris(ctx, state) {
  if (!ctx) return;
  ctx.clearRect(0, 0, BOARD_W, BOARD_H);
  ctx.fillStyle = '#141d3e';
  ctx.fillRect(0, 0, BOARD_W, BOARD_H);

  // 网格
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 1; c < COLS; c++) {
    ctx.moveTo(c * CELL + 0.5, 0);
    ctx.lineTo(c * CELL + 0.5, BOARD_H);
  }
  for (let r = 1; r < ROWS; r++) {
    ctx.moveTo(0, r * CELL + 0.5);
    ctx.lineTo(BOARD_W, r * CELL + 0.5);
  }
  ctx.stroke();

  // 危险提示：方块堆到顶部 5 行以内时，顶部泛红提醒
  const top = stackTop(state.board);
  if (top <= 4 && state.status !== 'over') {
    ctx.fillStyle = 'rgba(220,60,50,0.10)';
    ctx.fillRect(0, 0, BOARD_W, 5 * CELL);
    ctx.strokeStyle = 'rgba(255,90,80,0.6)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, BOARD_W - 2, 5 * CELL - 2);
  }

  // 已固定的方块
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const type = state.board[r][c];
      if (type) drawBlock(ctx, c * CELL, r * CELL, CELL, PIECE_COLORS[type]);
    }
  }

  const p = state.current;
  if (p) {
    const color = PIECE_COLORS[p.type];
    const gy = ghostY(state);
    const m = p.matrix;
    if (gy !== p.y) {
      for (let r = 0; r < m.length; r++) {
        for (let c = 0; c < m.length; c++) {
          if (m[r][c]) drawBlock(ctx, (p.x + c) * CELL, (gy + r) * CELL, CELL, color, 0.2);
        }
      }
    }
    for (let r = 0; r < m.length; r++) {
      for (let c = 0; c < m.length; c++) {
        if (m[r][c] && p.y + r >= 0) drawBlock(ctx, (p.x + c) * CELL, (p.y + r) * CELL, CELL, color);
      }
    }
  }

  if (state.status === 'over') {
    ctx.fillStyle = 'rgba(10,15,35,0.55)';
    ctx.fillRect(0, 0, BOARD_W, BOARD_H);
  }
}

/** 在 (cx, cy) 居中画一个小方块预览 */
function drawMini(ctx, type, cx, cy, size) {
  const m = TETROMINOES[type];
  if (!m) return;
  let minR = 99; let maxR = -1; let minC = 99; let maxC = -1;
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m.length; c++) {
      if (!m[r][c]) continue;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
    }
  }
  const w = (maxC - minC + 1) * size;
  const h = (maxR - minR + 1) * size;
  const ox = cx - w / 2 - minC * size;
  const oy = cy - h / 2 - minR * size;
  for (let r = minR; r <= maxR; r++) {
    for (let c = minC; c <= maxC; c++) {
      if (m[r][c]) drawBlock(ctx, ox + c * size, oy + r * size, size, PIECE_COLORS[type]);
    }
  }
}

/** 画“接下来”面板：types 可以是单个类型或最多 3 个类型的数组（自上而下） */
export function drawNext(ctx, types) {
  if (!ctx) return;
  ctx.clearRect(0, 0, NEXT_SIZE, NEXT_H);
  ctx.fillStyle = '#141d3e';
  ctx.fillRect(0, 0, NEXT_SIZE, NEXT_H);
  const list = (Array.isArray(types) ? types : [types]).slice(0, NEXT_COUNT);
  for (let i = 0; i < list.length; i++) {
    const type = list[i];
    if (!type || !TETROMINOES[type]) continue;
    if (i > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(12, i * PREVIEW_H + 0.5);
      ctx.lineTo(NEXT_SIZE - 12, i * PREVIEW_H + 0.5);
      ctx.stroke();
    }
    drawMini(ctx, type, NEXT_SIZE / 2, i * PREVIEW_H + PREVIEW_H / 2, i === 0 ? 21 : 16);
  }
}

/** 画“暂存”面板：没有暂存或本回合已经用过时颜色变淡 */
export function drawHold(ctx, type, available = true) {
  if (!ctx) return;
  ctx.clearRect(0, 0, NEXT_SIZE, PREVIEW_H);
  ctx.fillStyle = '#141d3e';
  ctx.fillRect(0, 0, NEXT_SIZE, PREVIEW_H);
  if (!type || !TETROMINOES[type]) return;
  ctx.globalAlpha = available ? 1 : 0.38;
  drawMini(ctx, type, NEXT_SIZE / 2, PREVIEW_H / 2, 20);
  ctx.globalAlpha = 1;
}

/* ============================================================
   界面与输入
   ============================================================ */

let ui = null;

function readBest() {
  try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch (_) { return 0; }
}

function writeBest(value) {
  try { localStorage.setItem(BEST_KEY, String(value)); } catch (_) { /* 忽略 */ }
}

function overlayVisible() {
  return ['#editor', '#entryEditor', '#dialog', '#renameDialog'].some((sel) => {
    const el = $(sel);
    return el && !el.hidden;
  });
}

function syncTetrisUi() {
  if (!ui) return;
  const { state, els, panel } = ui;
  if (state.status === 'over' && !ui.overHandled) {
    ui.overHandled = true;
    ui.lastRun = { score: state.score, lines: state.lines };
    if (state.score > ui.best) {
      ui.best = state.score;
      ui.newBest = true;
      writeBest(ui.best);
    } else {
      ui.newBest = false;
    }
  }
  if (state.status !== 'over') ui.overHandled = false;

  els.score.textContent = String(state.score);
  els.lines.textContent = String(state.lines);
  els.level.textContent = String(state.level);
  els.best.textContent = String(ui.best);
  if (els.combo) els.combo.textContent = state.combo > 0 ? `×${state.combo + 1}` : '—';

  const overlay = els.overlay;
  if (state.status === 'running') {
    overlay.hidden = true;
  } else {
    overlay.hidden = false;
    if (state.status === 'idle') {
      els.overlayTitle.textContent = '准备好了吗？';
      els.overlayText.textContent = '点“开始游戏”，或用下方按钮操作。每消 10 行升一级，连续消行、四连消和 T-Spin 有额外加分。';
      els.start.textContent = '开始游戏';
    } else if (state.status === 'paused') {
      els.overlayTitle.textContent = '已暂停';
      els.overlayText.textContent = '点“继续游戏”或按 P 键接着玩。';
      els.start.textContent = '继续游戏';
    } else {
      els.overlayTitle.textContent = '游戏结束';
      els.overlayText.textContent = `本局得分 ${state.score} 分，消除 ${state.lines} 行${ui.newBest ? '，新纪录！' : `（最高 ${ui.best} 分）`}。`;
      els.start.textContent = '再来一局';
    }
  }

  els.pause.disabled = state.status === 'idle' || state.status === 'over';
  els.pause.textContent = state.status === 'paused' ? '继续' : '暂停';
  panel.classList.toggle('is-playing', state.status === 'running');
}

/** 显示一条短暂的操作反馈（例如“四连消！”“T-Spin！”），自动隐藏 */
function showNotice(text) {
  if (!ui || !ui.els.notice || !text) return;
  const el = ui.els.notice;
  el.textContent = text;
  el.hidden = false;
  if (ui.noticeTimer) clearTimeout(ui.noticeTimer);
  ui.noticeTimer = setTimeout(() => {
    if (ui && ui.els.notice) ui.els.notice.hidden = true;
  }, 1600);
  if (ui.noticeTimer && typeof ui.noticeTimer.unref === 'function') ui.noticeTimer.unref();
}

function redrawTetris() {
  if (!ui) return;
  drawTetris(ui.ctx, ui.state);
  drawNext(ui.nextCtx, ui.state.queue);
  if (ui.holdCtx) drawHold(ui.holdCtx, ui.state.hold, ui.state.canHold !== false);
}

/** 把本帧产生的锁定 / 结束事件交给音乐模块播放音效和提示文字 */
function drainTetrisEvents() {
  if (!ui || !Array.isArray(ui.state.events) || !ui.state.events.length) return;
  const music = getMusic();
  const events = ui.state.events.splice(0, ui.state.events.length);
  for (const ev of events) {
    if (ev.type === 'lock') {
      if (ev.tspin) music.sfx('tspin');
      if (ev.cleared === 4) music.sfx('tetris');
      else if (ev.cleared > 0) music.sfx(`clear${Math.min(ev.cleared, 3)}`);
      else if (!ev.tspin) music.sfx('lock');
      if (ev.levelUp) music.sfx('levelup');
      const bits = [];
      if (ev.tspin) bits.push('T-Spin');
      if (ev.cleared === 4) bits.push('四连消');
      else if (ev.cleared > 0) bits.push(`消 ${ev.cleared} 行`);
      if (ev.combo > 0) bits.push(`${ev.combo + 1} 连击`);
      if (bits.length) showNotice(`${bits.join(' · ')}${ev.gained ? `  +${ev.gained}` : ''}`);
    } else if (ev.type === 'over') {
      music.sfx('over');
    }
  }
}

function syncTetrisAudio() {
  if (!ui) return;
  const music = getMusic();
  const st = ui.state.status;
  if (ui.panel.hidden || st === 'idle' || st === 'over') {
    music.stop();
  } else if (st === 'paused') {
    music.pause();
  } else if (st === 'running') {
    if (music.current === 'tetris') music.resume();
    else music.play('tetris');
  }
}

function refreshTetris() {
  redrawTetris();
  syncTetrisUi();
  syncTetrisAudio();
}

function startOrResume() {
  if (!ui) return;
  const { state } = ui;
  if (state.status === 'idle' || state.status === 'over') {
    startGame(state);
  } else if (state.status === 'paused') {
    state.status = 'running';
  }
  refreshTetris();
}

function togglePause() {
  if (!ui) return;
  const { state } = ui;
  if (state.status === 'running') state.status = 'paused';
  else if (state.status === 'paused') state.status = 'running';
  refreshTetris();
}

/** 执行一次方块操作：left | right | rotate | rotateCCW | down | drop | hold | toggle */
export function tetrisAction(action) {
  if (!ui) return false;
  const { state } = ui;
  if (action === 'toggle') { togglePause(); return true; }
  if (state.status !== 'running') return false;
  const music = getMusic();
  let ok = false;
  if (action === 'left') { ok = tryMove(state, -1, 0); if (ok) music.sfx('move'); }
  else if (action === 'right') { ok = tryMove(state, 1, 0); if (ok) music.sfx('move'); }
  else if (action === 'rotate') { ok = rotatePiece(state, 1); if (ok) music.sfx('rotate'); }
  else if (action === 'rotateCCW') { ok = rotatePiece(state, -1); if (ok) music.sfx('rotate'); }
  else if (action === 'down') ok = softDrop(state);
  else if (action === 'drop') { ok = hardDrop(state) >= 0; }
  else if (action === 'hold') { ok = holdPiece(state); if (ok) music.sfx('hold'); }
  else return false;
  drainTetrisEvents();
  refreshTetris();
  return ok;
}

function onTetrisKey(e) {
  if (!ui) return;
  if (ui.panel.hidden || overlayVisible()) return;
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const { state } = ui;
  const key = e.key;

  if (key === 'p' || key === 'P') {
    e.preventDefault();
    togglePause();
    return;
  }
  if ((state.status === 'idle' || state.status === 'over') && (key === 'Enter' || key === ' ')) {
    e.preventDefault();
    startOrResume();
    return;
  }
  if (state.status === 'paused' && (key === 'Enter' || key === ' ')) {
    e.preventDefault();
    startOrResume();
    return;
  }
  if (state.status !== 'running') return;

  let action = null;
  if (key === 'ArrowLeft' || key === 'a' || key === 'A') action = 'left';
  else if (key === 'ArrowRight' || key === 'd' || key === 'D') action = 'right';
  else if (key === 'ArrowDown' || key === 's' || key === 'S') action = 'down';
  else if (key === 'ArrowUp' || key === 'w' || key === 'W' || key === 'x' || key === 'X') action = 'rotate';
  else if (key === 'z' || key === 'Z') action = 'rotateCCW';
  else if (key === 'c' || key === 'C' || key === 'Shift') action = 'hold';
  else if (key === ' ') action = 'drop';
  if (!action) return;
  e.preventDefault();
  tetrisAction(action);
}

export function initTetris() {
  const panel = $('#panel-tetris');
  const canvas = $('#tetrisCanvas');
  const nextCanvas = $('#tetrisNext');
  if (!panel || !canvas || !nextCanvas) return;

  const ctx = canvas.getContext('2d');
  const nextCtx = nextCanvas.getContext('2d');
  const holdCanvas = $('#tetrisHold');
  const holdCtx = holdCanvas ? holdCanvas.getContext('2d') : null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(BOARD_W * dpr);
  canvas.height = Math.round(BOARD_H * dpr);
  if (ctx && typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  nextCanvas.width = Math.round(NEXT_SIZE * dpr);
  nextCanvas.height = Math.round(NEXT_H * dpr);
  if (nextCtx && typeof nextCtx.setTransform === 'function') nextCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (holdCanvas) {
    holdCanvas.width = Math.round(NEXT_SIZE * dpr);
    holdCanvas.height = Math.round(PREVIEW_H * dpr);
    if (holdCtx && typeof holdCtx.setTransform === 'function') holdCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  ui = {
    panel,
    ctx,
    nextCtx,
    holdCtx,
    state: createTetrisState(),
    best: readBest(),
    newBest: false,
    overHandled: false,
    lastRun: null,
    noticeTimer: null,
    els: {
      score: $('#tetrisScore'),
      lines: $('#tetrisLines'),
      level: $('#tetrisLevel'),
      best: $('#tetrisBest'),
      combo: $('#tetrisCombo'),
      notice: $('#tetrisNotice'),
      overlay: $('#tetrisOverlay'),
      overlayTitle: $('#tetrisOverlayTitle'),
      overlayText: $('#tetrisOverlayText'),
      start: $('#tetrisStart'),
      pause: $('#tetrisPause'),
    },
  };

  ui.els.start.addEventListener('click', startOrResume);
  ui.els.pause.addEventListener('click', togglePause);

  // 音乐开关（和红帽冒险共用同一个静音偏好）
  const musicBtn = $('#tetrisMusic');
  if (musicBtn) musicBtn.addEventListener('click', () => { toggleMusic(); });
  syncMusicButtons();
  document.addEventListener('visibilitychange', () => {
    const music = getMusic();
    if (document.hidden) music.pause();
    else if (ui && !ui.panel.hidden && ui.state.status === 'running') music.resume();
  });

  // 手机操作按钮：有 PointerEvent 时用 pointerdown 支持按住连发，否则退回 click
  const pad = $('.tetris-pad');
  if (pad) {
    if (typeof window.PointerEvent === 'function') {
      // 按手指（pointerId）分别记录，两个拇指同时按（比如按住 ◀ 再用另一指点 ⟳ / 落底）互不干扰：
      // 连发只跟着「正在连发的那个手指」，抬别的指头不会把它停掉；应用切后台/失焦时全部停掉
      const held = new Map(); // pointerId -> action
      let repeatTimer = null;
      let repeatAction = null;
      let repeatId = null;
      const stopRepeat = () => {
        if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
        repeatAction = null;
        repeatId = null;
      };
      const startRepeat = (id, action) => {
        stopRepeat();
        repeatAction = action;
        repeatId = id;
        repeatTimer = setInterval(() => {
          if (!ui || ui.panel.hidden || ui.state.status !== 'running' || !held.has(repeatId)) { stopRepeat(); return; }
          tetrisAction(repeatAction);
        }, 110);
      };
      const onPadDown = (e) => {
        const btn = e.target.closest('[data-tetris]');
        if (!btn) return;
        e.preventDefault();
        const action = btn.dataset.tetris;
        const id = e.pointerId;
        if (ui.state.status !== 'running') {
          // 不在游戏中：只有 ▼ 能开始 / 继续，其余按钮不生效
          if (action !== 'down') return;
          startOrResume();
          if (ui.state.status !== 'running') return;
        } else {
          tetrisAction(action);
        }
        held.set(id, action);
        if (action === 'left' || action === 'right' || action === 'down') startRepeat(id, action);
      };
      const onPadUp = (e) => {
        if (!held.has(e.pointerId)) return;
        held.delete(e.pointerId);
        if (repeatId !== e.pointerId) return; // 抬起的不是正在连发的手指：连发照旧
        stopRepeat();
        // 如果另一个手指还按着方向键，换它接着连发
        for (const [pid, act] of held) {
          if (act === 'left' || act === 'right' || act === 'down') { startRepeat(pid, act); break; }
        }
      };
      const releaseAll = () => { held.clear(); stopRepeat(); };
      pad.addEventListener('pointerdown', onPadDown);
      window.addEventListener('pointerup', onPadUp);
      window.addEventListener('pointercancel', onPadUp);
      window.addEventListener('blur', releaseAll);
      document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
    } else {
      pad.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-tetris]');
        if (!btn) return;
        if (btn.dataset.tetris === 'down' && ui.state.status !== 'running') { startOrResume(); return; }
        tetrisAction(btn.dataset.tetris);
      });
    }
  }

  document.addEventListener('keydown', onTetrisKey);

  let last = 0;
  let lastSig = '';
  const loop = (ts) => {
    requestAnimationFrame(loop);
    const dt = last ? Math.min(50, ts - last) : 0;
    last = ts;
    if (!ui) return;
    if (ui.panel.hidden) {
      // 离开分区自动暂停，避免在别的页面里悄悄结束
      if (ui.state.status === 'running') {
        ui.state.status = 'paused';
        syncTetrisUi();
      }
      syncTetrisAudio();
      return;
    }
    if (ui.state.status === 'running') {
      stepTetris(ui.state, dt);
      drainTetrisEvents();
      redrawTetris();
      syncTetrisAudio();
    }
    const sig = `${ui.state.status}|${ui.state.score}|${ui.state.lines}|${ui.state.level}|${ui.state.next}|${ui.state.combo}|${ui.state.hold}|${ui.state.queue.join('')}`;
    if (sig !== lastSig) {
      lastSig = sig;
      syncTetrisUi();
    }
  };

  refreshTetris();
  requestAnimationFrame(loop);
}

/** 测试/调试用：读取当前界面状态（没有初始化时返回 null） */
export function tetrisDebugState() {
  return ui ? ui.state : null;
}
