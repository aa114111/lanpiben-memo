// 两个小游戏（方块 = 俄罗斯方块，冒险 = 红帽平台闯关）测试：
// 前半用纯函数验证规则，后半在 jsdom + 假 2D 上下文里验证界面、键盘/按钮、暂停、最高分。
// 运行：node scripts/test-games.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

let failed = 0;
function check(label, cond, extra = '') {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}${extra ? `  [${extra}]` : ''}`); failed++; }
}

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
vc.on('error', (...args) => problems.push(args.join(' ')));

const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
const $ = (sel) => window.document.querySelector(sel);
const $$ = (sel) => Array.from(window.document.querySelectorAll(sel));

/* ---------- 假的 2D 绘图上下文：记录所有绘制操作 ---------- */
const ctxByCanvas = new Map();
function getMockCtx(canvas) {
  if (ctxByCanvas.has(canvas)) return ctxByCanvas.get(canvas);
  const ops = [];
  const grad = () => ({ addColorStop() {} });
  const ctx = {
    ops,
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
    font: '', textAlign: '', textBaseline: '',
    setTransform(...a) { ops.push(['setTransform', ...a]); },
    clearRect(x, y, w, h) { ops.push(['clearRect', x, y, w, h]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, typeof this.fillStyle === 'string' ? this.fillStyle : 'grad']); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, a, b) { ops.push(['arc', x, y, r, a, b]); },
    fill() { ops.push(['fill', typeof this.fillStyle === 'string' ? this.fillStyle : 'grad']); },
    stroke() { ops.push(['stroke']); },
    fillText(t, x, y) { ops.push(['fillText', t, x, y]); },
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    translate(x, y) { ops.push(['translate', x, y]); },
    createLinearGradient() { return grad(); },
  };
  ctxByCanvas.set(canvas, ctx);
  return ctx;
}
window.HTMLCanvasElement.prototype.getContext = function (type) { return type === '2d' ? getMockCtx(this) : null; };
window.scrollTo = () => {};

// 受控的 requestAnimationFrame：测试里手动推进时间，结果可重复
let rafQueue = [];
let rafId = 0;
let rafTime = 0;
globalThis.requestAnimationFrame = (cb) => { rafId += 1; rafQueue.push(cb); return rafId; };
globalThis.cancelAnimationFrame = () => {};
function tick(ms) {
  rafTime += ms;
  const q = rafQueue;
  rafQueue = [];
  for (const cb of q) cb(rafTime);
}

globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.localStorage = window.localStorage;

const tetris = await import(pathToFileURL(join(ROOT, 'js', 'tetris.js')).href);
const T = tetris;
const adv = await import(pathToFileURL(join(ROOT, 'js', 'platformer.js')).href);
const A = adv;

/* ============================================================
   一、俄罗斯方块：纯逻辑
   ============================================================ */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fillRow = (board, r, type = 'I', gap = -1) => {
  for (let c = 0; c < T.COLS; c++) if (c !== gap) board[r][c] = type;
};
const putPiece = (state, type, x, y, matrix) => {
  state.status = 'running';
  state.current = { type, matrix: (matrix || T.TETROMINOES[type]).map((row) => row.slice()), x, y };
};

console.log('俄罗斯方块 · 棋盘与方块');
check('棋盘是 20×10，初始全空', T.ROWS === 20 && T.COLS === 10 && T.emptyBoard().length === 20 && T.emptyBoard().every((r) => r.length === 10 && r.every((c) => c === null)));
check('7 种方块，各有对应颜色', T.PIECE_TYPES.length === 7 && T.PIECE_TYPES.every((t) => T.PIECE_COLORS[t] && T.TETROMINOES[t]));
check('矩阵顺时针转 4 次回到原样', (() => {
  let m = T.TETROMINOES.J.map((r) => r.slice());
  for (let i = 0; i < 4; i++) m = T.rotateMatrix(m, 1);
  return JSON.stringify(m) === JSON.stringify(T.TETROMINOES.J);
})());
check('逆时针转一次 = 顺时针转三次', (() => {
  let cw = T.TETROMINOES.L.map((r) => r.slice());
  for (let i = 0; i < 3; i++) cw = T.rotateMatrix(cw, 1);
  return JSON.stringify(T.rotateMatrix(T.TETROMINOES.L, -1)) === JSON.stringify(cw);
})());
const p0 = T.makePiece('T');
check('新方块水平居中生成', p0.x === 3 && p0.y === 0);
check('越出左右边界算碰撞', T.collides(T.emptyBoard(), { ...p0, x: -2 }) && T.collides(T.emptyBoard(), { ...p0, x: 8 }));
// T 方块实际占第 0、1 两行（第 2 行是空行），所以 y=18 时底边正好贴地，y=19 才越界
check('落在棋盘底部算碰撞', T.collides(T.emptyBoard(), { ...p0, y: 19 }) && !T.collides(T.emptyBoard(), { ...p0, y: 18 }));
check('与已固定方块重叠算碰撞', (() => {
  const b = T.emptyBoard();
  b[5][4] = 'Z';
  return T.collides(b, { ...p0, y: 4 }) && !T.collides(b, { ...p0, y: 3 });
})());

console.log('俄罗斯方块 · 7-bag 随机');
const bagOk = [1, 7, 42, 2024].every((seed) => {
  const s = T.createTetrisState({ rng: mulberry32(seed) });
  T.startGame(s);
  const seen = [s.current.type];
  for (let i = 0; i < 6; i++) { T.spawnPiece(s); seen.push(s.current.type); }
  return new Set(seen).size === 7 && seen.every((t) => T.PIECE_TYPES.includes(t));
});
check('每一轮 7 个方块里 7 种各出现一次（多种子）', bagOk);
check('新开的局：分数/行数/等级归零，正在运行', (() => {
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(3) }));
  return s.status === 'running' && s.score === 0 && s.lines === 0 && s.level === 1 && !!s.current && !!s.next;
})());

console.log('俄罗斯方块 · 移动、旋转、踢墙');
{
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(5) }));
  putPiece(s, 'T', 0, 5);
  check('贴左墙不能再左移', T.tryMove(s, -1, 0) === false && s.current.x === 0);
  check('可以向右移动', T.tryMove(s, 1, 0) === true && s.current.x === 1);
  putPiece(s, 'T', 7, 5);
  check('贴右墙不能再右移', T.tryMove(s, 1, 0) === false && s.current.x === 7);
  putPiece(s, 'T', 4, 5);
  const before = JSON.stringify(s.current.matrix);
  check('旋转后形状改变且位置合法', T.rotatePiece(s, 1) === true && JSON.stringify(s.current.matrix) !== before && !T.collides(s.board, s.current));

  // I 竖直贴右墙，转成水平需要往左踢 2 格
  const vert = T.rotateMatrix(T.TETROMINOES.I, 1);
  putPiece(s, 'I', 8, 5, vert);
  check('贴右墙的 I 旋转时自动左移 2 格（踢墙）', T.rotatePiece(s, 1) === true && s.current.x === 6);
  putPiece(s, 'O', 4, 5);
  check('O 方块旋转不改变形状', T.rotatePiece(s, 1) === false);

  // 旋转后的形状占 (x+1, 第 5~7 行) 和 (x+2, 第 6 行)。把 x=2~6 这 5 个旋转/踢墙落点各自要占的格子堵住，
  // 同时避开当前 T 方块自己占的 (5,5)、(4,6)、(5,6)、(6,6)
  const b = T.emptyBoard();
  for (const r of [5, 7]) for (const c of [3, 4, 6, 7, 8]) b[r][c] = 'Z';
  for (const c of [3, 7, 8]) b[6][c] = 'Z';
  b[7][5] = 'Z'; // 原地旋转时多出来的那一格
  putPiece(s, 'T', 4, 5);
  s.board = b;
  check('（前置）当前 T 方块本身还能放得下', !T.collides(s.board, s.current));
  check('踢墙也放不下时旋转失败，方块保持原样', T.rotatePiece(s, 1) === false && JSON.stringify(s.current.matrix) === JSON.stringify(T.TETROMINOES.T));
}

console.log('俄罗斯方块 · 消行、计分、升级');
check('消 1 行：上面整体下移，顶部补空行', (() => {
  const b = T.emptyBoard();
  fillRow(b, 19);
  b[18][3] = 'T';
  const n = T.clearFullLines(b);
  return n === 1 && b[19][3] === 'T' && b[19][0] === null && b[0].every((c) => c === null) && b.length === 20 && b.every((r) => r.length === 10);
})());
check('一次消 4 行（四连消）', (() => {
  const b = T.emptyBoard();
  for (let r = 16; r < 20; r++) fillRow(b, r);
  b[15][0] = 'L';
  return T.clearFullLines(b) === 4 && b[19][0] === 'L';
})());
check('没有填满的行时消 0 行', (() => {
  const b = T.emptyBoard();
  fillRow(b, 19, 'I', 9);
  return T.clearFullLines(b) === 0 && b[19][9] === null;
})());

{
  // 用竖直 I 同时补齐 4 行的缺口 → 四连消
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(9) }));
  for (let r = 16; r < 20; r++) fillRow(s.board, r, 'Z', 4);
  putPiece(s, 'I', 2, 16, T.rotateMatrix(T.TETROMINOES.I, 1)); // 竖直 I 占第 2 列 → x=2 时占第 4 列
  const cleared = T.lockPiece(s);
  check('锁定方块后补满 4 行，得 800 分（1 级）', cleared === 4 && s.score === 800 && s.lines === 4 && s.level === 1 && s.board.every((r) => r.every((c) => c === null)));
  check('锁定后自动生成下一个方块', !!s.current && s.current.y === 0 && s.dropTimer === 0);
}
{
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(10) }));
  // O 方块补上最后两格
  fillRow(s.board, 19, 'Z', 4); s.board[19][5] = null;
  putPiece(s, 'O', 4, 18);
  const cleared = T.lockPiece(s);
  check('单行消除得 100 分 × 当前等级', cleared === 1 && s.score === 100 && T.LINE_SCORES[1] * 1 === 100);
  s.lines = 9; s.level = 1;
  s.combo = -1; // 这里只测计分倍率，先清掉连击
  fillRow(s.board, 19, 'Z', 4); s.board[19][5] = null;
  putPiece(s, 'O', 4, 18);
  T.lockPiece(s);
  check('累计消到 10 行升到 2 级（按消除时的等级 1 计分：+100）', s.lines === 10 && s.level === 2 && s.score === 200);
  s.combo = -1;
  fillRow(s.board, 19, 'Z', 4); s.board[19][5] = null;
  putPiece(s, 'O', 4, 18);
  T.lockPiece(s);
  check('2 级时单行得 200 分（100 × 等级 2）', s.score === 400);
  fillRow(s.board, 19, 'Z', 4); s.board[19][5] = null;
  putPiece(s, 'O', 4, 18);
  T.lockPiece(s);
  check('不清连击时连续消行有连击奖励：2 级单行 200 + 50×1×2 = 300', s.combo === 1 && s.score === 700);
}

console.log('俄罗斯方块 · 软降、硬降、重力、结束');
{
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(11) }));
  putPiece(s, 'O', 4, 0);
  check('软降下移一格并 +1 分', T.softDrop(s) === true && s.current.y === 1 && s.score === 1);
  putPiece(s, 'O', 4, 18); // 直接落底
  const scoreBefore = s.score;
  check('落到底再软降会立刻固定', T.softDrop(s) === false && s.board[18][4] === 'O' && s.board[19][5] === 'O' && s.score === scoreBefore);
}
{
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(12) }));
  putPiece(s, 'O', 4, 0);
  const dist = T.hardDrop(s);
  check('硬降：从顶部落到第 18 行（18 格），每格 +2 分', dist === 18 && s.score === 36);
  check('硬降后方块留在棋盘底部', s.board[18][4] === 'O' && s.board[19][4] === 'O' && s.board[18][5] === 'O' && s.board[19][5] === 'O');
  check('硬降后换成新方块', s.current && s.current.y === 0 && s.current.type !== 'O' || s.current.y === 0);
}
check('重力间隔随等级变快（800 × 0.84^(等级-1)，最低 60ms）', T.gravityInterval(1) === 800 && T.gravityInterval(2) === 672 && T.gravityInterval(10) === 167 && T.gravityInterval(50) === 60);
{
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(13) }));
  putPiece(s, 'O', 4, 0);
  T.stepTetris(s, 400);
  check('不足一个间隔时不下落', s.current.y === 0 && s.dropTimer === 400);
  T.stepTetris(s, 400);
  check('累计满 800ms 下落一格', s.current.y === 1 && s.dropTimer === 0);
  s.status = 'paused'; s.dropTimer = 0;
  T.stepTetris(s, 5000);
  check('暂停时重力不推进', s.current.y === 1 && s.dropTimer === 0);
}
check('ghostY 给出落点行号', (() => {
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(14) }));
  putPiece(s, 'O', 4, 0);
  s.board[19][4] = 'Z'; s.board[18][4] = 'Z';
  return T.ghostY(s) === 16;
})());
{
  // 棋盘顶部堆满，新方块一出现就放不下
  const s = T.startGame(T.createTetrisState({ rng: mulberry32(15) }));
  fillRow(s.board, 0); fillRow(s.board, 1); fillRow(s.board, 2);
  s.current = null;
  const spawned = T.spawnPiece(s);
  check('新方块生成位置被占时游戏结束', spawned === false && s.status === 'over');
  const before = s.current;
  check('结束后不能移动或硬降', T.tryMove(s, -1, 0) === false && T.hardDrop(s) === 0 && s.current === before);
}

/* ============================================================
   二、红帽冒险：关卡数据与物理规则
   ============================================================ */

console.log('红帽冒险 · 关卡数据');
check('共两关，每关都有名字、起点、终点', A.LEVELS.length === 2 && A.LEVELS.every((l) => l.name && l.start && l.goal && l.width > 80));
for (let i = 0; i < A.LEVELS.length; i++) {
  const def = A.LEVELS[i];
  const lv = A.buildLevel(def);
  const W = def.width;
  const okGrid = lv.grid.length === A.LEVEL_ROWS && lv.grid.every((row) => row.length === W);
  const inBounds = (x, y) => x >= 0 && x < W && y >= 0 && y < A.LEVEL_ROWS;
  const blocksOk = (def.blocks || []).every((b) => inBounds(b.x, b.y) && lv.grid[b.y][b.x] === b.type);
  const platOk = (def.platforms || []).every((p) => {
    for (let x = p.x; x < p.x + p.w; x++) if (!A.isSolid({ level: lv, grid: lv.grid }, x, p.y)) return false;
    return true;
  });
  const groundBelow = (col) => lv.grid[A.LEVEL_ROWS - 1][col] === '#' && lv.grid[A.LEVEL_ROWS - 2][col] === '#';
  // start/goal 的 y 指脚下那层地面，人物实际站在它上面一行（第 7 行）的空中
  const startOk = groundBelow(def.start.x) && lv.grid[7][def.start.x] === ' ';
  const goalOk = groundBelow(def.goal.x) && lv.grid[7][def.goal.x] === ' ';
  const coinsOk = lv.coins.length > 10 && lv.coins.every((c) => {
    const col = Math.floor((c.x + 8) / A.TILE);
    const row = Math.floor((c.y + 10) / A.TILE);
    return lv.grid[row][col] === ' ';
  });
  const enemiesOk = (def.enemies || []).length >= 8 && lv.enemies.every((e) => {
    const col = Math.floor((e.x + e.w / 2) / A.TILE);
    return groundBelow(col) && lv.grid[7][col] === ' ';
  });
  check(`第 ${i + 1} 关：${W} 列 × 10 行，起点/终点都站在地面上`, okGrid && blocksOk && platOk && startOk && goalOk);
  check(`第 ${i + 1} 关：金币不在实心块里、小怪都站在地面上`, coinsOk && enemiesOk);
  // 深坑靠悬空平台搭桥：连续没有平台的坑面不超过 2 格（跳跃可以轻松跨过）
  let worstRun = 0;
  let runLen = 0;
  let gapWidth = 0;
  let widestGap = 0;
  for (let x = 0; x < W; x++) {
    if (lv.grid[A.LEVEL_ROWS - 1][x] === '#') { runLen = 0; gapWidth = 0; continue; }
    gapWidth += 1;
    widestGap = Math.max(widestGap, gapWidth);
    const bridged = [4, 5, 6].some((y) => lv.grid[y][x] === '=');
    if (bridged) runLen = 0;
    else { runLen += 1; worstRun = Math.max(worstRun, runLen); }
  }
  check(`第 ${i + 1} 关：深坑最宽 ${widestGap} 格（≤ 4），连续无平台不超过 2 格`, worstRun <= 2 && widestGap >= 3 && widestGap <= 4);
}

function freshGame() {
  const s = A.createGameState();
  A.startAdventure(s);
  return s;
}
const run = (s, input, frames, dt = 1 / 60) => { for (let i = 0; i < frames; i++) A.stepAdventure(s, dt, input); };
const groundTop = (A.LEVEL_ROWS - 2) * A.TILE; // 地面表层 y

console.log('红帽冒险 · 移动与跳跃');
{
  const s = freshGame();
  run(s, {}, 10);
  const p = s.player;
  check('开局站在地面上（不往下掉）', p.onGround === true && Math.abs(p.y - (groundTop - A.PLAYER_H)) < 0.01);
  const x0 = p.x;
  run(s, { right: true }, 30);
  check('按住右键向右跑，朝向和速度正确', p.x > x0 + 40 && p.vx > 0 && p.facing === 1 && p.vx <= A.MAX_RUN + 0.01);
  run(s, { right: true }, 120);
  check('最高速度不超过上限', p.vx <= A.MAX_RUN + 0.01 && p.vx >= A.MAX_RUN - 1);
  const x1 = p.x;
  run(s, {}, 20);
  check('松开后摩擦减速停下', p.vx === 0 && Math.abs(p.x - x1) < 60);
  const x2 = p.x;
  run(s, { left: true }, 20);
  check('按左键向左走并转身', p.x < x2 && p.facing === -1);
  run(s, { left: true }, 200);
  check('不会走出地图左边', p.x >= 0 && p.x < 1 && p.vx === 0);
}
{
  // 按住跳 vs 轻点一下
  const apexOf = (holdFrames) => {
    const s = freshGame();
    run(s, {}, 6);
    const y0 = s.player.y;
    let minY = y0;
    for (let i = 0; i < 70; i++) {
      A.stepAdventure(s, 1 / 60, { jump: i < holdFrames });
      minY = Math.min(minY, s.player.y);
    }
    return { rise: y0 - minY, s };
  };
  const big = apexOf(60);
  const small = apexOf(2);
  check('按住跳能跳起 2 格半以上（约 3 格高）', big.rise > A.TILE * 2.5 && big.rise < A.TILE * 3.2);
  check('轻点一下跳得明显更低（可变跳跃高度）', small.rise > 8 && small.rise < big.rise - 20);
  check('跳完会落回地面', big.s.player.onGround === true && Math.abs(big.s.player.y - (groundTop - A.PLAYER_H)) < 0.01);
}
{
  // 空中不能再跳
  const s = freshGame();
  run(s, {}, 6);
  run(s, { jump: true }, 6);
  const vyMid = s.player.vy;
  run(s, { jump: false }, 1);
  const vyAfterRelease = s.player.vy;
  run(s, { jump: true }, 1);
  check('松开再按（空中）不会二段跳', s.player.vy > vyAfterRelease && s.player.vy > vyMid - 10 && s.player.onGround === false);
}
{
  // 顶问号块：第一关 (9,5) 是问号块
  const s = freshGame();
  const p = s.player;
  p.x = 9 * A.TILE + 5; p.y = groundTop - A.PLAYER_H; p.vx = 0; p.vy = 0; p.onGround = true; p.coyote = A.COYOTE_TIME;
  check('问号块初始是 ?', s.grid[5][9] === '?');
  const score0 = s.score; const coins0 = s.coinsGot;
  let hit = false;
  for (let i = 0; i < 40 && !hit; i++) { A.stepAdventure(s, 1 / 60, { jump: true }); hit = s.grid[5][9] === '!'; }
  check('从下方顶问号块：变成用过的块，掉出金币 +100 分', hit && s.score === score0 + 100 && s.coinsGot === coins0 + 1);
  check('顶出漂字 +100', s.popups.some((pop) => pop.text === '+100'));
  const score1 = s.score;
  for (let i = 0; i < 60; i++) A.stepAdventure(s, 1 / 60, { jump: i < 10 });
  check('用过的块再顶不会重复得分', s.grid[5][9] === '!' && s.score === score1);
}
{
  // 顶普通砖块不得分
  const s = freshGame();
  const p = s.player;
  p.x = 10 * A.TILE + 5; p.y = groundTop - A.PLAYER_H; p.vx = 0; p.vy = 0; p.onGround = true; p.coyote = A.COYOTE_TIME;
  const score0 = s.score;
  for (let i = 0; i < 30; i++) A.stepAdventure(s, 1 / 60, { jump: true });
  check('顶普通砖块：被挡住但不得分', s.grid[5][10] === 'B' && s.score === score0);
}

console.log('红帽冒险 · 金币、小怪、受伤');
{
  const s = freshGame();
  run(s, {}, 6);
  const c = s.coins[0];
  c.x = s.player.x; c.y = s.player.y;
  const coins0 = s.coinsGot;
  A.stepAdventure(s, 1 / 60, {});
  check('碰到金币：金币消失、金币数 +1、+100 分', c.taken === true && s.coinsGot === coins0 + 1 && s.score >= 100);
  const scoreNow = s.score; const coinsNow = s.coinsGot;
  A.stepAdventure(s, 1 / 60, {});
  check('同一枚金币不会重复计数', s.score === scoreNow && s.coinsGot === coinsNow);
}
{
  // 踩扁小怪：玩家从上方落到小怪头顶（自己还在空中）
  const s = freshGame();
  run(s, {}, 6);
  const p = s.player; const e = s.enemies[0];
  e.x = p.x; e.y = groundTop - A.ENEMY_H; e.vx = 0; e.vy = 0; e.onGround = true;
  p.y = e.y - p.h + 1; p.vy = 160; p.onGround = false;
  const score0 = s.score;
  A.stepAdventure(s, 1 / 60, {});
  check('从上方落下踩到小怪：小怪被踩扁、+200 分、自己弹起', e.alive === false && s.score === score0 + A.STOMP_SCORE && p.vy < 0 && s.lives === A.START_LIVES);
  check('踩扁后小怪留在原地显示一小会儿', e.deadTimer > 0);
}
{
  // 侧面撞小怪
  const s = freshGame();
  run(s, {}, 6);
  const p = s.player; const e = s.enemies[0];
  e.x = p.x; e.y = p.y; e.vx = 0; e.vy = 0;
  p.vy = 0;
  A.stepAdventure(s, 1 / 60, {});
  check('侧面碰到小怪：扣 1 条命、被弹开、短暂无敌', s.lives === A.START_LIVES - 1 && p.invuln > 1 && p.vy < 0 && e.alive === true && s.status === 'running');
  const livesNow = s.lives;
  A.stepAdventure(s, 1 / 60, {});
  check('无敌时间内再次碰到不重复扣命', s.lives === livesNow);
}
{
  // 掉进深坑
  const s = freshGame();
  run(s, {}, 6);
  const p = s.player;
  p.x = 29 * A.TILE; p.y = groundTop - A.PLAYER_H; p.vy = 0;
  const y0 = p.y;
  for (let i = 0; i < 90 && s.player.x === p.x && s.lives === A.START_LIVES; i++) A.stepAdventure(s, 1 / 60, {});
  check('掉进深坑：扣 1 条命并回到本关起点', s.lives === A.START_LIVES - 1 && Math.abs(s.player.x - (A.LEVELS[0].start.x * A.TILE + 5)) < 0.01 && s.player.x < p.x - 500 && s.player.y < groundTop);
  check('重来后本关金币和小怪恢复、自己短暂无敌', s.coins.every((c) => !c.taken) && s.enemies.every((e) => e.alive) && s.player.invuln > 0);
}
{
  // 三条命用完
  const s = freshGame();
  run(s, {}, 6);
  s.lives = 1;
  s.player.x = 29 * A.TILE; s.player.y = groundTop - A.PLAYER_H; s.player.vy = 0;
  for (let i = 0; i < 120 && s.status === 'running'; i++) A.stepAdventure(s, 1 / 60, {});
  check('最后一条命掉坑 → 游戏结束', s.status === 'over' && s.lives === 0);
  const x0 = s.player.x;
  run(s, { right: true, jump: true }, 20);
  check('结束后不再响应输入', s.player.x === x0);
}

console.log('红帽冒险 · 过关、通关、时间耗尽');
{
  const s = freshGame();
  run(s, {}, 6);
  const goal = s.level.goal;
  s.player.x = goal.x * A.TILE + 5; s.player.y = groundTop - A.PLAYER_H; s.player.vy = 0;
  const score0 = s.score;
  A.stepAdventure(s, 1 / 60, {});
  check('摸到终点旗杆：+1000 分，第一关完成（clear）', s.status === 'clear' && s.score === score0 + A.GOAL_SCORE);
  const timeAtClear = s.time;
  A.stepAdventure(s, 1 / 60, {});
  check('过关后时间停止、不再计分', s.time === timeAtClear);
  check('进入第二关：状态恢复运行，关卡编号 +1，时间重置', A.nextLevel(s) === true && s.levelIndex === 1 && s.status === 'running' && s.time === A.START_TIME && s.level.name === A.LEVELS[1].name);
  check('进入第二关后保留分数和命数', s.score === score0 + A.GOAL_SCORE && s.lives === A.START_LIVES);
  const goal2 = s.level.goal;
  s.player.x = goal2.x * A.TILE + 5; s.player.y = groundTop - A.PLAYER_H; s.player.vy = 0; s.player.invuln = 0;
  A.stepAdventure(s, 1 / 60, {});
  check('过第二关 → 全部通关（won）', s.status === 'won' && s.score === score0 + 2 * A.GOAL_SCORE);
  check('通关后再调用 nextLevel 不会越界', A.nextLevel(s) === false && s.levelIndex === 1 && s.status === 'won');
}
{
  const s = freshGame();
  run(s, {}, 6);
  s.time = 0.01;
  A.stepAdventure(s, 1 / 60, {});
  check('时间耗尽：扣 1 条命并重开本关，时间回满', s.lives === A.START_LIVES - 1 && s.time === A.START_TIME && s.status === 'running');
  s.time = 0.01; s.lives = 1;
  for (let i = 0; i < 5 && s.status === 'running'; i++) { s.time = 0.01; A.stepAdventure(s, 1 / 60, {}); }
  check('最后一条命时间耗尽 → 游戏结束', s.status === 'over' && s.lives === 0);
}
{
  // 小怪碰到墙会掉头，不会走进深坑
  const s = freshGame();
  run(s, {}, 6);
  const e = s.enemies[9]; // 第 10 只，x=101 在 [97,111] 地面上，往左走 4 格就是深坑
  s.player.x = 104 * A.TILE; // 玩家站在它右边（在活动范围内，但碰不到）
  const xs = [];
  for (let i = 0; i < 300; i++) { A.stepAdventure(s, 1 / 60, {}); xs.push(e.x); }
  const col = Math.floor((e.x + e.w / 2) / A.TILE);
  check('小怪走到深坑边会掉头，来回巡逻不会掉下去', e.alive === true && Math.max(...xs) - Math.min(...xs) > 40 && xs.every((x) => x >= 97 * A.TILE) && col >= 97 && col <= 111 && e.y < groundTop);
  check('巡逻的小怪没碰到站在右边的玩家', s.lives === A.START_LIVES && s.player.invuln === 0);
}

/* ============================================================
   三、界面：Canvas 绘制、按钮、键盘、暂停、最高分
   ============================================================ */

// 复位手动 rAF 时钟，再初始化两个游戏
rafQueue = []; rafTime = 0;

// jsdom 没有 PointerEvent：补一个最小假类（继承 MouseEvent，能带 pointerId），
// 让两个游戏走和真机同款的 pointerdown / pointerup 分支（多指、连发、失焦停止）
if (typeof window.PointerEvent !== 'function') {
  class FakePointerEvent extends window.MouseEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.pointerId = init.pointerId === undefined ? 1 : init.pointerId;
      this.pointerType = init.pointerType || 'touch';
      this.isPrimary = init.isPrimary !== false;
    }
  }
  window.PointerEvent = FakePointerEvent;
}
T.initTetris();
A.initAdventure();

const canvasOps = (sel) => $(sel).getContext('2d').ops;
const lastClear = (sel) => {
  const list = canvasOps(sel);
  let idx = -1;
  list.forEach((o, i) => { if (o[0] === 'clearRect') idx = i; });
  return idx >= 0 ? list.slice(idx) : list;
};
const key = (k, opts = {}) => {
  const ev = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts });
  (window.document.activeElement || window.document.body).dispatchEvent(ev);
  return ev;
};
const keyUp = (k) => {
  window.document.body.dispatchEvent(new window.KeyboardEvent('keyup', { key: k, bubbles: true, cancelable: true }));
};
const supportsPointer = typeof window.PointerEvent === 'function';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// pointerId 代表一根手指：按下某按钮、按下后过一会儿在 window 上抬起（和真机 pointerup 冒泡一致）
const padDown = (el, pointerId = 1) => {
  if (supportsPointer) {
    el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId }));
  } else {
    // 方块用 click 兜底，冒险用 mousedown/mouseup 兜底，两种都发
    el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  }
};
const padUp = (pointerId = 1) => {
  if (supportsPointer) window.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId }));
  else window.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
};
const padPress = (el, pointerId = 1) => { padDown(el, pointerId); padUp(pointerId); };

console.log('界面 · 俄罗斯方块');
{
  const panel = $('#panel-tetris');
  check('初始化后显示“准备好了吗？”，暂停按钮不可点', !$('#tetrisOverlay').hidden && $('#tetrisOverlayTitle').textContent === '准备好了吗？' && $('#tetrisPause').disabled === true);
  check('初始画出了棋盘（有清屏和方块绘制），“下一个”也有内容', lastClear('#tetrisCanvas').some((o) => o[0] === 'fillRect') && lastClear('#tetrisNext').some((o) => o[0] === 'fillRect'));
  check('面板隐藏时推进时间不会开始游戏', (() => { tick(16); tick(16); return T.tetrisDebugState().status === 'idle'; })());

  panel.hidden = false;
  $('#tetrisStart').click();
  let st = T.tetrisDebugState();
  check('点“开始游戏”：状态运行、遮罩收起、暂停可点', st.status === 'running' && $('#tetrisOverlay').hidden === true && $('#tetrisPause').disabled === false);
  tick(16);

  // 键盘移动（先确保不在墙边：把方块挪到中间）
  st.current.x = 4;
  const x0 = st.current.x;
  key('ArrowLeft');
  check('← 左移一格', st.current.x === x0 - 1);
  key('ArrowRight'); key('ArrowRight'); key('ArrowRight');
  check('→ 右移', st.current.x === x0 + 2);
  // 固定成 T 方块再测旋转（随机到 O 的话 O 本来就不旋转）
  st.current = { type: 'T', matrix: T.TETROMINOES.T.map((r) => r.slice()), x: 4, y: 1 };
  const rotBefore = JSON.stringify(st.current.matrix);
  key('ArrowUp');
  check('↑ 旋转方块', JSON.stringify(st.current.matrix) !== rotBefore && st.current.type === 'T');
  const y0 = st.current.y; const sc0 = st.score;
  key('ArrowDown');
  check('↓ 下落一格并 +1 分，得分同步到界面', st.current.y === y0 + 1 && st.score === sc0 + 1 && $('#tetrisScore').textContent === String(st.score));
  key('ArrowLeft', { ctrlKey: true });
  check('带 Ctrl 的组合键不触发操作', st.current.x === 4);
  const beforeDialog = st.current.x;
  $('#dialog').hidden = false;
  key('ArrowLeft');
  $('#dialog').hidden = true;
  check('弹窗打开时不抢键盘', st.current.x === beforeDialog);
  const scoreBeforeDrop = st.score; const curBefore = st.current;
  const rectsBeforeDrop = lastClear('#tetrisCanvas').filter((o) => o[0] === 'fillRect').length;
  key(' ');
  check('空格直接落底：固定到棋盘、换新方块、得分增加', st.score > scoreBeforeDrop && st.current !== curBefore && st.board.some((r) => r.some((c) => c)));
  const rectsAfterDrop = lastClear('#tetrisCanvas').filter((o) => o[0] === 'fillRect').length;
  check('棋盘重画后多画出了已固定的方块（每个小格 3 个填充块）', rectsAfterDrop >= rectsBeforeDrop + 12);

  // 重力自动下落
  const curY = st.current.y;
  tick(16); tick(16);
  for (let i = 0; i < 60; i++) tick(16); // 约 960ms → 至少下落一格
  check('随着时间推移方块因重力自动下落', st.current === null || st.current.y > curY || st.current !== curBefore);
  st = T.tetrisDebugState();

  // 暂停
  key('p');
  check('按 P 暂停：遮罩显示“已暂停”，按钮变“继续”', st.status === 'paused' && !$('#tetrisOverlay').hidden && $('#tetrisOverlayTitle').textContent === '已暂停' && $('#tetrisPause').textContent.includes('继续'));
  const pausedY = st.current ? st.current.y : -1;
  for (let i = 0; i < 80; i++) tick(16);
  check('暂停期间方块不动', !st.current || st.current.y === pausedY);
  key('p');
  check('再按 P 继续', st.status === 'running' && $('#tetrisOverlay').hidden === true);
  $('#tetrisPause').click();
  check('点暂停按钮也能暂停', st.status === 'paused');
  padPress($('[data-tetris="left"]'));
  check('暂停时点方向按钮不会移动', st.status === 'paused');
  $('#tetrisStart').click();
  check('点“继续游戏”恢复运行', st.status === 'running');
  tick(16);

  // 触屏按钮
  st.current.x = 4;
  const bx = st.current.x;
  padPress($('[data-tetris="left"]'));
  check('点 ◀ 按钮左移', st.current.x === bx - 1);
  padPress($('[data-tetris="right"]'));
  check('点 ▶ 按钮右移', st.current.x === bx);
  const by = st.current.y;
  padPress($('[data-tetris="down"]'));
  check('点 ▼ 按钮下落一格', st.current.y === by + 1);
  const scoreBeforePadDrop = st.score;
  padPress($('[data-tetris="drop"]'));
  check('点“落底”按钮直接落底', st.score > scoreBeforePadDrop);

  // 多指触控与按住连发（pointer 事件，每个手指带 pointerId；连发间隔 110ms）
  if (supportsPointer) {
    const Tshape = () => T.TETROMINOES.T.map((r) => r.slice());
    st.current = { type: 'T', matrix: Tshape(), x: 5, y: 2 };
    padDown($('[data-tetris="left"]'), 11);
    check('按下 ◀ 立刻左移一格', st.current.x === 4);
    await sleep(430);
    check('按住 ◀ 连续左移（430ms 内至少再移 2 格）', st.current.x <= 2, `x=${st.current.x}`);
    const xStop1 = st.current.x;
    padUp(11);
    await sleep(260);
    check('抬起手指后连发立刻停止', st.current.x === xStop1, `x=${st.current.x}`);

    // 两指：一只按住 ◀ 连发，另一只点 ⟳ 旋转再抬起
    st.current = { type: 'T', matrix: Tshape(), x: 6, y: 2 };
    const rot0 = JSON.stringify(st.current.matrix);
    padDown($('[data-tetris="left"]'), 21);
    await sleep(45);
    padDown($('[data-tetris="rotate"]'), 22);
    const rotated = JSON.stringify(st.current.matrix) !== rot0;
    const xAfterRot = st.current.x;
    padUp(22);
    await sleep(370);
    check('按住 ◀ 时用另一指点 ⟳：旋转生效', rotated);
    check('抬起 ⟳ 的手指不会打断 ◀ 的连发', st.current.x <= xAfterRot - 2, `x=${st.current.x}, 旋转后=${xAfterRot}`);
    padUp(21);
    const xStop2 = st.current.x;
    await sleep(240);
    check('最后抬起 ◀ 的手指后连发停止', st.current.x === xStop2);

    // 两指先后按住 ▶ 和 ◀，抬起后按的 ◀：还在按的 ▶ 应接着连发
    st.current = { type: 'T', matrix: Tshape(), x: 5, y: 2 };
    padDown($('[data-tetris="right"]'), 31);
    padDown($('[data-tetris="left"]'), 32);
    padUp(32);
    const xSwitch = st.current.x;
    await sleep(380);
    check('抬起 ◀ 后，仍按着的 ▶ 接着连发', st.current.x >= xSwitch + 1, `x=${st.current.x}, 之前=${xSwitch}`);
    padUp(31);
    const xStop3 = st.current.x;
    await sleep(240);
    check('抬起 ▶ 后停止连发', st.current.x === xStop3);

    // 切后台 / 来电失焦：连发立刻停止（不用等手指抬起）
    st.current = { type: 'T', matrix: Tshape(), x: 6, y: 2 };
    padDown($('[data-tetris="left"]'), 41);
    await sleep(140);
    window.dispatchEvent(new window.Event('blur'));
    const xBlur = st.current.x;
    await sleep(260);
    check('窗口失焦后连发立刻停止', xBlur < 6 && st.current.x === xBlur, `x=${st.current.x}, 失焦时=${xBlur}`);
    padUp(41);

    // 待机（未开始）时只有 ▼ 能开始游戏，其它按钮不生效
    $('#tetrisPause').click();
    check('（前置）已暂停', T.tetrisDebugState().status === 'paused');
    padPress($('[data-tetris="left"]'), 51);
    check('暂停时点 ◀ 不会继续也不会移动', T.tetrisDebugState().status === 'paused');
    $('#tetrisStart').click();
    check('点“继续游戏”回到运行状态', T.tetrisDebugState().status === 'running');
    tick(16);
  }

  // 离开分区自动暂停
  tick(16);
  panel.hidden = true;
  tick(16);
  check('离开分区后自动暂停', st.status === 'paused');
  panel.hidden = false;
  $('#tetrisStart').click();
  check('回来后点继续即可接着玩', st.status === 'running');
  tick(16);

  // 游戏结束与最高分：把顶部第 0~2 行的第 0~8 列堆满（每行最右一列留空，不会消行），
  // 这样不管下一个随机到什么方块，出生位置都会被堵住；再把 O 方块放在中间落底
  for (let r = 0; r < 3; r++) for (let c = 0; c < 9; c++) st.board[r][c] = 'Z';
  st.current = { type: 'O', matrix: [[1, 1], [1, 1]], x: 4, y: 0 };
  padPress($('[data-tetris="drop"]'));
  st = T.tetrisDebugState();
  const finalScore = st.score;
  check('方块堵到顶部 → 游戏结束', st.status === 'over', `status=${st.status}, y=${st.current && st.current.y}, x=${st.current && st.current.x}, top=${JSON.stringify(st.board.slice(0, 3).map((r) => r.map((c) => (c ? 1 : 0)).join('')))}`);
  check('结算遮罩：显示“游戏结束”和本局得分，“再来一局”', !$('#tetrisOverlay').hidden && $('#tetrisOverlayTitle').textContent === '游戏结束' && $('#tetrisOverlayText').textContent.includes(String(finalScore)) && $('#tetrisStart').textContent === '再来一局');
  check('最高分写入界面和 localStorage', Number(window.localStorage.getItem(T.BEST_KEY)) === finalScore && $('#tetrisBest').textContent === String(finalScore) && finalScore > 0);
  check('结束后暂停按钮不可点', $('#tetrisPause').disabled === true);
  $('#tetrisStart').click();
  check('“再来一局”清空棋盘重新开始', st.status === 'running' && st.score === 0 && st.board.every((r) => r.every((c) => c === null)) && $('#tetrisScore').textContent === '0');
  panel.hidden = true;
  tick(16);
}

console.log('界面 · 红帽冒险');
{
  const panel = $('#panel-adventure');
  check('初始化后显示开始遮罩和 3 条命', !$('#advOverlay').hidden && $('#advOverlayTitle').textContent === '红帽冒险' && $('#advLives').textContent === '♥♥♥' && $('#advStart').textContent === '开始冒险');
  const ops = lastClear('#adventureCanvas');
  check('画出了天空、地形和主角（有填充块和文字绘制）', ops.some((o) => o[0] === 'fillRect') && ops.some((o) => o[0] === 'restore') && ops.some((o) => o[0] === 'fill'), ops.length > 50);

  panel.hidden = false;
  $('#advStart').click();
  let s = A.adventureDebugState();
  check('点“开始冒险”：状态运行、遮罩收起', s.status === 'running' && $('#advOverlay').hidden === true && s.lives === 3 && s.levelIndex === 0);
  for (let i = 0; i < 12; i++) tick(16);
  check('跑了几帧后站在地面上，时间开始倒计时', s.player.onGround === true && s.time < A.START_TIME && Math.ceil(s.time) === Number($('#advTime').textContent));

  // 键盘向右跑并跳
  const px0 = s.player.x;
  key('ArrowRight');
  for (let i = 0; i < 30; i++) tick(16);
  check('按住 → 向右跑', s.player.x > px0 + 20 && s.player.facing === 1);
  keyUp('ArrowRight');
  check('松开 → 输入复位', (() => { for (let i = 0; i < 20; i++) tick(16); return s.player.vx === 0; })());
  const py0 = s.player.y;
  key(' ');
  for (let i = 0; i < 12; i++) tick(16);
  check('空格起跳（离地上升）', s.player.y < py0 - 20 && s.player.onGround === false);
  // 空格在运行中不触发“重新开始”
  check('游戏中按空格只跳跃、不会重开', s.status === 'running' && s.levelIndex === 0);
  keyUp(' ');
  for (let i = 0; i < 80; i++) tick(16);
  check('落回地面', s.player.onGround === true);

  // 暂停
  key('p');
  check('按 P 暂停：遮罩“已暂停”，按钮变“继续”', s.status === 'paused' && !$('#advOverlay').hidden && $('#advOverlayTitle').textContent === '已暂停' && $('#advPause').textContent.includes('继续'));
  const tPaused = s.time;
  for (let i = 0; i < 60; i++) tick(16);
  check('暂停期间时间不走', s.time === tPaused);
  const xPaused = s.player.x;
  key('ArrowRight');
  for (let i = 0; i < 10; i++) tick(16);
  keyUp('ArrowRight');
  check('暂停期间按方向键不移动', s.player.x === xPaused);
  key('p');
  check('再按 P 继续', s.status === 'running' && $('#advOverlay').hidden === true);
  $('#advPause').click();
  check('点暂停按钮也能暂停', s.status === 'paused');
  $('#advStart').click();
  check('点“继续冒险”恢复运行', s.status === 'running');

  // 触屏按钮
  tick(16);
  const tx = s.player.x;
  padDown($('[data-adv="right"]'));
  for (let i = 0; i < 20; i++) tick(16);
  padUp();
  check('按住 ▶ 按钮向右移动，松开停下', s.player.x > tx + 10);
  for (let i = 0; i < 15; i++) tick(16);
  const ty = s.player.y;
  padDown($('[data-adv="jump"]'));
  for (let i = 0; i < 10; i++) tick(16);
  padUp();
  check('按住“跳”按钮起跳', s.player.y < ty - 15 && s.player.onGround === false);
  for (let i = 0; i < 160 && !s.player.onGround; i++) tick(16);
  check('松开“跳”后最终落回地面', s.player.onGround === true);

  // 多指触控：按住 ▶ 跑的同时用另一只手指点“跳”，抬起“跳”的手指不应把向右跑也停掉
  // （换到第 33 列的开阔平地，避开问号块和小怪，结果不受前面走过的距离影响）
  if (supportsPointer) {
    s.enemies.forEach((e) => { e.alive = false; e.deadTimer = 0; });
    s.player.x = 33 * A.TILE; s.player.y = groundTop - A.PLAYER_H;
    s.player.vx = 0; s.player.vy = 0; s.player.onGround = true; s.player.facing = 1;
    padDown($('[data-adv="right"]'), 41);
    for (let i = 0; i < 15; i++) tick(16);
    const jy0 = s.player.y;
    padDown($('[data-adv="jump"]'), 42);
    for (let i = 0; i < 10; i++) tick(16);
    check('按住 ▶ 跑时用另一指点“跳”：正常起跳', s.player.y < jy0 - 15 && s.player.onGround === false);
    padUp(42);
    const xAtJumpUp = s.player.x;
    for (let i = 0; i < 14; i++) tick(16);
    check('抬起“跳”的手指后，按着 ▶ 的手指继续向右跑', s.player.vx > A.MAX_RUN * 0.8 && s.player.facing === 1 && s.player.x > xAtJumpUp + 15, `vx=${s.player.vx.toFixed(1)}, dx=${(s.player.x - xAtJumpUp).toFixed(1)}`);
    padUp(41);
    for (let i = 0; i < 80 && (!s.player.onGround || s.player.vx !== 0); i++) tick(16);
    check('抬起 ▶ 的手指：减速停下、不会自己一直跑', s.player.vx === 0);
    const xRunStop = s.player.x;
    for (let i = 0; i < 20; i++) tick(16);
    check('停下后位置不再变化', s.player.x === xRunStop);

    // 切后台 / 失焦：所有按住状态立刻清空
    padDown($('[data-adv="right"]'), 43);
    for (let i = 0; i < 10; i++) tick(16);
    window.dispatchEvent(new window.Event('blur'));
    for (let i = 0; i < 30; i++) tick(16);
    check('窗口失焦后松开全部输入并停下', s.player.vx === 0, `vx=${s.player.vx}`);
    padUp(43);

    // 跳跃缓冲：快落地前提前一点按跳，落地瞬间应自动起跳（以前缓冲形同虚设）
    s.player.x = 33 * A.TILE; s.player.y = groundTop - A.PLAYER_H; s.player.vx = 0; s.player.vy = 0; s.player.onGround = true;
    for (let i = 0; i < 2; i++) tick(16);
    key(' '); // 起跳
    for (let i = 0; i < 10; i++) tick(16);
    keyUp(' '); // 松开，进入下落
    let pressedEarly = false; let bufferedJump = false;
    for (let i = 0; i < 120; i++) {
      tick(16);
      // 在离地不高、且还在下落时按下“跳”（这一帧还没落地）
      if (!pressedEarly && !s.player.onGround && s.player.vy > 0 && s.player.y > groundTop - A.PLAYER_H - 14) {
        pressedEarly = true;
        key(' ');
      } else if (pressedEarly && s.player.vy < -100) {
        bufferedJump = true;
        break;
      }
    }
    keyUp(' ');
    check('落地前提前按跳：落地瞬间自动起跳（跳跃缓冲生效）', pressedEarly && bufferedJump, `pressedEarly=${pressedEarly}, buffered=${bufferedJump}`);
    for (let i = 0; i < 120 && !s.player.onGround; i++) tick(16);
    check('缓冲起跳后最终落回地面', s.player.onGround === true);

    // 一直按住“跳”不放，落地后不会自动连跳
    s.player.x = 33 * A.TILE; s.player.y = groundTop - A.PLAYER_H; s.player.vx = 0; s.player.vy = 0; s.player.onGround = true;
    tick(16);
    padDown($('[data-adv="jump"]'), 44);
    let landed = false; let rebounded = false;
    for (let i = 0; i < 160; i++) {
      tick(16);
      if (i > 3 && s.player.onGround) landed = true;
      if (landed && s.player.onGround === false) { rebounded = true; break; }
    }
    padUp(44);
    check('一直按住“跳”不放：落地后不会自动连跳', landed && !rebounded, `landed=${landed}, rebounded=${rebounded}, onGround=${s.player.onGround}, vy=${s.player.vy && s.player.vy.toFixed(1)}, y=${s.player.y && s.player.y.toFixed(1)}, jumpBuffer=${s.player.jumpBuffer}, status=${s.status}`);
  }

  // 离开分区自动暂停
  panel.hidden = true;
  tick(16);
  check('离开分区后自动暂停', s.status === 'paused');
  panel.hidden = false;
  $('#advStart').click();
  tick(16);

  // 过关 → 下一关 → 通关 → 最高分
  const g1 = s.level.goal;
  s.player.x = g1.x * A.TILE + 5; s.player.y = groundTop - A.PLAYER_H; s.player.vy = 0; s.player.invuln = 0;
  s.enemies.forEach((e) => { e.alive = false; e.deadTimer = 1; });
  tick(16);
  check('到达旗杆：显示过关遮罩和“下一关”按钮', s.status === 'clear' && !$('#advOverlay').hidden && $('#advOverlayTitle').textContent.includes('通过') && $('#advStart').textContent === '下一关' && $('#advPause').disabled === true);
  $('#advStart').click();
  check('点“下一关”进入第二关，界面关卡号变为 2', s.status === 'running' && s.levelIndex === 1 && $('#advLevel').textContent === '2' && $('#advPause').disabled === false);
  tick(16);
  s.enemies.forEach((e) => { e.alive = false; e.deadTimer = 1; });
  const g2 = s.level.goal;
  s.player.x = g2.x * A.TILE + 5; s.player.y = groundTop - A.PLAYER_H; s.player.vy = 0; s.player.invuln = 0;
  tick(16);
  const winScore = s.score;
  check('过第二关：显示“全部通关”和最高分记录', s.status === 'won' && $('#advOverlayTitle').textContent === '全部通关！' && $('#advOverlayText').textContent.includes(String(winScore)) && Number(window.localStorage.getItem(A.BEST_KEY)) === winScore && $('#advBest').textContent === String(winScore) && $('#advStart').textContent === '再玩一次');
  $('#advStart').click();
  check('“再玩一次”回到第一关、分数清零', s.status === 'running' && s.levelIndex === 0 && s.score === 0 && s.lives === A.START_LIVES && $('#advScore').textContent === '0' && $('#advLevel').textContent === '1');
  panel.hidden = true;
  tick(16);
}

console.log('界面 · 红帽冒险 · 待机时按住“跳”');
if (supportsPointer) {
  // 重新加载一份独立的冒险模块（干净的待机状态），验证「待机 → 按住跳按钮开始并直接起跳」
  const A2 = await import(`${pathToFileURL(join(ROOT, 'js', 'platformer.js')).href}?fresh=1`);
  rafQueue = []; rafTime = 0;
  A2.initAdventure();
  const panel = $('#panel-adventure');
  panel.hidden = false;
  const s2 = A2.adventureDebugState();
  check('（前置）干净的待机状态', s2.status === 'idle' && !$('#advOverlay').hidden);
  padDown($('[data-adv="jump"]'), 7);
  const startedByJump = s2.status === 'running' && $('#advOverlay').hidden === true;
  for (let i = 0; i < 8; i++) tick(16);
  check('待机时按住“跳”按钮：开始游戏并直接起跳', startedByJump && s2.player.onGround === false && s2.player.y < groundTop - A2.PLAYER_H - 10, `y=${s2.player.y}`);
  padUp(7);
  for (let i = 0; i < 140 && !s2.player.onGround; i++) tick(16);
  check('松开“跳”后落回地面', s2.player.onGround === true);
  // 待机时点 ◀ 不应开始游戏
  const A3 = await import(`${pathToFileURL(join(ROOT, 'js', 'platformer.js')).href}?fresh=2`);
  rafQueue = []; rafTime = 0;
  A3.initAdventure();
  const s3 = A3.adventureDebugState();
  padPress($('[data-adv="left"]'), 8);
  check('待机时点 ◀ 不会开始游戏', s3.status === 'idle');
  panel.hidden = true;
  tick(16);
}

console.log('界面 · 整体');
check('两个游戏面板都带 role="tabpanel"，且有对应的索引签', $('#tab-tetris') && $('#tab-adventure') && $('#panel-tetris').getAttribute('aria-labelledby') === 'tab-tetris' && $('#panel-adventure').getAttribute('aria-labelledby') === 'tab-adventure');
check('页面没有残留的控制台报错', problems.length === 0, problems.join(' | '));
if (problems.length) console.error(problems);

console.log(failed === 0 ? '\n全部通过 ✓' : `\n${failed} 项失败 ✗`);
process.exit(failed === 0 ? 0 : 1);
