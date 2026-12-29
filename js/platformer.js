// 红帽冒险：横版平台闯关（玩法类似经典超级玛丽，角色、敌人、场景全部用 Canvas 自绘，不使用任何原作素材）。
// 前半部分是关卡数据与纯逻辑（不碰 DOM），后半部分是界面、键盘/触屏操作和 Canvas 绘制。

import { $ } from './util.js';
import { getMusic, toggleMusic, syncMusicButtons } from './game-music.js';

export const TILE = 32;
export const VIEW_W = 480;
export const VIEW_H = 320;
export const LEVEL_ROWS = 10;

export const GRAVITY = 1600;
export const MAX_FALL = 720;
export const MAX_RUN = 160;
export const ACCEL = 1500;
export const FRICTION = 1800;
export const JUMP_V = 560;
export const JUMP_CUT = 220;
export const COYOTE_TIME = 0.09;
export const JUMP_BUFFER = 0.12;
export const STOMP_BOUNCE = 330;

export const PLAYER_W = 22;
export const PLAYER_H = 28;
export const ENEMY_W = 26;
export const ENEMY_H = 26;
export const ENEMY_SPEED = 42;

export const START_LIVES = 3;
export const START_TIME = 300;
export const COIN_SCORE = 100;
export const STOMP_SCORE = 200;
export const GOAL_SCORE = 1000;

/** 实心方块：地面、砖块、问号块、用过的块、悬空平台 */
export const SOLID = new Set(['#', 'B', '?', '!', '=']);

export const BEST_KEY = 'lanpiben.adventure.best';

/* ============================================================
   关卡数据（列/行都是格子坐标；10 行，最下面两行是地面）
   ============================================================ */

export const LEVELS = [
  {
    name: '第一关 · 青草地',
    width: 112,
    start: { x: 3, y: 8 },
    goal: { x: 107, y: 8 },
    // [起始列, 结束列]，地面占据最下面两行；中间的空档就是深坑
    ground: [[0, 27], [31, 61], [65, 93], [97, 111]],
    blocks: [
      { type: '?', x: 9, y: 5 },
      { type: 'B', x: 10, y: 5 }, { type: '?', x: 11, y: 5 }, { type: 'B', x: 12, y: 5 },
      { type: '?', x: 16, y: 4 },
      { type: 'B', x: 16, y: 6 }, { type: 'B', x: 17, y: 6 }, { type: '?', x: 18, y: 6 }, { type: 'B', x: 19, y: 6 },
      { type: 'B', x: 24, y: 5 }, { type: '?', x: 25, y: 5 }, { type: 'B', x: 26, y: 5 },
      { type: '?', x: 38, y: 5 }, { type: '?', x: 39, y: 5 },
      { type: 'B', x: 44, y: 6 }, { type: 'B', x: 45, y: 6 }, { type: 'B', x: 46, y: 6 },
      { type: '?', x: 52, y: 4 },
      { type: 'B', x: 56, y: 5 }, { type: '?', x: 57, y: 5 }, { type: 'B', x: 58, y: 5 },
      { type: '?', x: 72, y: 5 }, { type: 'B', x: 73, y: 5 }, { type: '?', x: 74, y: 5 },
      { type: 'B', x: 80, y: 4 }, { type: 'B', x: 81, y: 4 }, { type: '?', x: 82, y: 4 }, { type: 'B', x: 83, y: 4 },
      { type: '?', x: 88, y: 6 },
      { type: 'B', x: 102, y: 5 }, { type: '?', x: 103, y: 5 }, { type: 'B', x: 104, y: 5 },
    ],
    platforms: [
      { x: 28, y: 6, w: 2 },
      { x: 62, y: 6, w: 2 },
      { x: 94, y: 6, w: 2 },
    ],
    coins: [
      { x: 6, y: 6, n: 3 },
      { x: 14, y: 5, n: 2 },
      { x: 21, y: 7, n: 2 },
      { x: 28, y: 4, n: 2 },
      { x: 34, y: 6, n: 3 },
      { x: 41, y: 7, n: 2 },
      { x: 47, y: 5, n: 3 },
      { x: 54, y: 6, n: 2 },
      { x: 62, y: 4, n: 2 },
      { x: 68, y: 6, n: 3 },
      { x: 76, y: 7, n: 2 },
      { x: 85, y: 6, n: 2 },
      { x: 94, y: 4, n: 2 },
      { x: 99, y: 6, n: 3 },
    ],
    enemies: [
      { x: 14, row: 8 }, { x: 22, row: 8 },
      { x: 37, row: 8 }, { x: 43, row: 8 }, { x: 55, row: 8 },
      { x: 69, row: 8 }, { x: 77, row: 8 },
      { x: 87, row: 8 }, { x: 91, row: 8 },
      { x: 101, row: 8 },
    ],
  },
  {
    name: '第二关 · 砖塔与深坑',
    width: 120,
    start: { x: 2, y: 8 },
    goal: { x: 115, y: 8 },
    ground: [[0, 14], [18, 30], [35, 48], [53, 66], [71, 86], [91, 119]],
    blocks: [
      { type: '?', x: 6, y: 5 },
      { type: 'B', x: 10, y: 6 }, { type: '?', x: 11, y: 6 }, { type: 'B', x: 12, y: 6 },
      { type: '?', x: 15, y: 4 },
      { type: '?', x: 22, y: 5 }, { type: 'B', x: 23, y: 5 }, { type: '?', x: 24, y: 5 },
      { type: 'B', x: 27, y: 4 }, { type: 'B', x: 28, y: 4 }, { type: '?', x: 29, y: 4 },
      { type: '?', x: 37, y: 6 }, { type: 'B', x: 38, y: 6 }, { type: '?', x: 39, y: 6 },
      { type: 'B', x: 42, y: 4 }, { type: '?', x: 43, y: 4 }, { type: 'B', x: 44, y: 4 },
      { type: '?', x: 50, y: 5 },
      { type: 'B', x: 56, y: 5 }, { type: '?', x: 57, y: 5 }, { type: 'B', x: 58, y: 5 },
      { type: 'B', x: 61, y: 6 }, { type: '?', x: 62, y: 6 },
      { type: '?', x: 68, y: 4 },
      { type: '?', x: 74, y: 5 }, { type: 'B', x: 75, y: 5 }, { type: '?', x: 76, y: 5 },
      { type: 'B', x: 80, y: 4 }, { type: 'B', x: 81, y: 4 }, { type: 'B', x: 82, y: 4 },
      { type: '?', x: 88, y: 5 },
      { type: 'B', x: 94, y: 5 }, { type: '?', x: 95, y: 5 }, { type: 'B', x: 96, y: 5 },
      { type: '?', x: 104, y: 6 }, { type: 'B', x: 105, y: 6 },
    ],
    platforms: [
      { x: 15, y: 6, w: 3 },
      { x: 31, y: 6, w: 3 },
      { x: 49, y: 6, w: 3 },
      { x: 67, y: 6, w: 3 },
      { x: 87, y: 6, w: 3 },
    ],
    coins: [
      { x: 3, y: 6, n: 3 },
      { x: 8, y: 4, n: 2 },
      { x: 15, y: 4, n: 2 },
      { x: 20, y: 7, n: 2 },
      { x: 31, y: 4, n: 2 },
      { x: 40, y: 5, n: 2 },
      { x: 45, y: 7, n: 2 },
      { x: 49, y: 4, n: 2 },
      { x: 54, y: 6, n: 2 },
      { x: 63, y: 5, n: 2 },
      { x: 67, y: 4, n: 2 },
      { x: 72, y: 7, n: 2 },
      { x: 78, y: 6, n: 2 },
      { x: 87, y: 4, n: 2 },
      { x: 92, y: 6, n: 3 },
      { x: 100, y: 7, n: 2 },
      { x: 108, y: 6, n: 3 },
    ],
    enemies: [
      { x: 7, row: 8 }, { x: 11, row: 8 },
      { x: 21, row: 8 }, { x: 26, row: 8 }, { x: 28, row: 8 },
      { x: 38, row: 8 }, { x: 45, row: 8 },
      { x: 56, row: 8 }, { x: 63, row: 8 },
      { x: 74, row: 8 }, { x: 83, row: 8 },
      { x: 94, row: 8 }, { x: 100, row: 8 }, { x: 102, row: 8 },
      { x: 109, row: 8 }, { x: 112, row: 8 },
    ],
  },
];

/* ============================================================
   关卡构建
   ============================================================ */

export function buildLevel(def) {
  const width = def.width;
  const rows = LEVEL_ROWS;
  const grid = Array.from({ length: rows }, () => Array(width).fill(' '));
  for (const [a, b] of def.ground || []) {
    for (let x = Math.max(0, a); x <= Math.min(width - 1, b); x++) {
      grid[rows - 2][x] = '#';
      grid[rows - 1][x] = '#';
    }
  }
  for (const b of def.blocks || []) {
    if (b.y >= 0 && b.y < rows && b.x >= 0 && b.x < width) grid[b.y][b.x] = b.type;
  }
  for (const p of def.platforms || []) {
    for (let x = Math.max(0, p.x); x < Math.min(width, p.x + p.w); x++) {
      if (grid[p.y][x] === ' ') grid[p.y][x] = '=';
    }
  }
  const coins = [];
  for (const c of def.coins || []) {
    const n = c.n || 1;
    for (let i = 0; i < n; i++) {
      const col = c.x + i;
      if (col >= width || grid[c.y][col] !== ' ') continue;
      coins.push({ x: col * TILE + 8, y: c.y * TILE + 6, w: 16, h: 20, taken: false });
    }
  }
  const enemies = (def.enemies || []).map((e) => ({
    x: e.x * TILE + (TILE - ENEMY_W) / 2,
    y: e.row * TILE - ENEMY_H,
    w: ENEMY_W,
    h: ENEMY_H,
    vx: -ENEMY_SPEED,
    vy: 0,
    onGround: false,
    alive: true,
    deadTimer: 0,
  }));
  return { name: def.name, width, rows, grid, coins, enemies, start: def.start, goal: def.goal };
}

export function isSolid(state, col, row) {
  if (col < 0 || col >= state.level.width) return true;
  if (row < 0 || row >= state.level.rows) return false;
  return SOLID.has(state.grid[row][col]);
}

export function makePlayer(level) {
  return {
    x: level.start.x * TILE + (TILE - PLAYER_W) / 2,
    y: level.start.y * TILE - PLAYER_H,
    w: PLAYER_W,
    h: PLAYER_H,
    vx: 0,
    vy: 0,
    onGround: false,
    facing: 1,
    invuln: 0,
    coyote: 0,
    jumpBuffer: 0,
    walk: 0,
  };
}

/** 新开一局（从第 0 关开始，3 条命） */
export function createGameState() {
  return {
    levelIndex: 0,
    score: 0,
    coinsGot: 0,
    lives: START_LIVES,
    time: START_TIME,
    status: 'idle', // idle | running | paused | clear | won | over
    prevJump: false,
    cameraX: 0,
    popups: [],
    animTime: 0,
    events: [], // 给界面层播音效用（'jump' / 'coin' / 'stomp' / 'hurt' / 'die' / 'goal' / 'over'）
    ...loadLevel(0),
  };
}

/** 载入某一关（保留分数、命数等外面传入的进度） */
function loadLevel(index) {
  const level = buildLevel(LEVELS[index]);
  return {
    level,
    grid: level.grid,
    player: makePlayer(level),
    enemies: level.enemies,
    coins: level.coins,
  };
}

/** 死亡或重开本关：重置这一关的方块、金币、敌人和位置，时间恢复 */
export function resetLevel(state) {
  Object.assign(state, loadLevel(state.levelIndex));
  state.time = START_TIME;
  state.prevJump = false;
  state.popups = [];
  state.events = [];
  state.cameraX = 0;
}

export function startAdventure(state) {
  state.levelIndex = 0;
  state.score = 0;
  state.coinsGot = 0;
  state.lives = START_LIVES;
  state.status = 'running';
  resetLevel(state);
  return state;
}

/** 进入下一关（通关当前关后调用）；已经是最后一关则通关 */
export function nextLevel(state) {
  if (state.levelIndex + 1 >= LEVELS.length) {
    state.status = 'won';
    return false;
  }
  state.levelIndex += 1;
  state.status = 'running';
  resetLevel(state);
  return true;
}

/* ============================================================
   物理与规则
   ============================================================ */

function collideX(state) {
  const p = state.player;
  const top = Math.floor(p.y / TILE);
  const bottom = Math.floor((p.y + p.h - 1) / TILE);
  if (p.vx > 0) {
    const col = Math.floor((p.x + p.w - 1) / TILE);
    for (let r = top; r <= bottom; r++) {
      if (isSolid(state, col, r)) {
        p.x = col * TILE - p.w;
        p.vx = 0;
        return;
      }
    }
  } else if (p.vx < 0) {
    const col = Math.floor(p.x / TILE);
    for (let r = top; r <= bottom; r++) {
      if (isSolid(state, col, r)) {
        p.x = (col + 1) * TILE;
        p.vx = 0;
        return;
      }
    }
  }
}

function collideY(state) {
  const p = state.player;
  const left = Math.floor(p.x / TILE);
  const right = Math.floor((p.x + p.w - 1) / TILE);
  if (p.vy > 0) {
    // 用脚底实际位置（p.y + p.h）判断是否踩实地面：站在地面时重力每帧只让脚底沉下不到 1 像素，
    // 若像以前那样减 1 像素再取整，会每隔一帧漏判一次（onGround 时真时假、脚下轻微抖动）
    const row = Math.floor((p.y + p.h) / TILE);
    for (let c = left; c <= right; c++) {
      if (isSolid(state, c, row)) {
        p.y = row * TILE - p.h;
        p.vy = 0;
        p.onGround = true;
        return;
      }
    }
  } else if (p.vy < 0) {
    const row = Math.floor(p.y / TILE);
    for (let c = left; c <= right; c++) {
      if (isSolid(state, c, row)) {
        p.y = (row + 1) * TILE;
        p.vy = 0;
        bumpBlock(state, c, row);
        return;
      }
    }
  }
}

/** 顶到方块：问号块变成用过的块并掉出一枚金币；砖块只挡住 */
function bumpBlock(state, col, row) {
  if (row < 0 || row >= state.level.rows || col < 0 || col >= state.level.width) return;
  if (state.grid[row][col] !== '?') return;
  state.grid[row][col] = '!';
  state.coinsGot += 1;
  state.score += 100;
  state.popups.push({ x: col * TILE + TILE / 2, y: row * TILE - 6, text: '+100', life: 0.8 });
  if (Array.isArray(state.events)) state.events.push('coin');
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** 玩家受伤：扣一条命，原地向上弹起并短暂无敌；命用完则游戏结束
 *  （不再朝面向的反方向横向击退——以前站在坑边被身后小怪碰到时，会被这一下推进坑里） */
export function hurtPlayer(state) {
  const p = state.player;
  if (p.invuln > 0 || state.status !== 'running') return;
  state.lives -= 1;
  if (state.lives <= 0) {
    state.lives = 0;
    state.status = 'over';
    if (Array.isArray(state.events)) state.events.push('over');
    return;
  }
  p.invuln = 1.6;
  p.vy = -260;
  p.vx = 0;
  p.onGround = false;
  state.popups.push({ x: p.x + p.w / 2, y: p.y - 4, text: '-1 命', life: 1 });
  if (Array.isArray(state.events)) state.events.push('hurt');
}

/** 掉坑或时间耗尽：扣一条命，回到本关起点；命用完则游戏结束 */
function playerDied(state, cause = 'pit') {
  if (state.status !== 'running') return;
  state.lives -= 1;
  if (state.lives <= 0) {
    state.lives = 0;
    state.status = 'over';
    if (Array.isArray(state.events)) state.events.push('over');
    return;
  }
  resetLevel(state);
  state.player.invuln = 1.2;
  const p = state.player;
  state.popups.push({
    x: p.x + p.w / 2,
    y: p.y - 12,
    text: cause === 'time' ? '时间到 -1 命' : '掉坑了 -1 命',
    life: 1.3,
  });
  if (Array.isArray(state.events)) state.events.push('die');
}

function stepPlayer(state, dt, input) {
  const p = state.player;
  const left = !!input.left;
  const right = !!input.right;
  const jump = !!input.jump;

  if (left && !right) { p.vx -= ACCEL * dt; p.facing = -1; }
  else if (right && !left) { p.vx += ACCEL * dt; p.facing = 1; }
  else {
    const f = FRICTION * dt;
    if (Math.abs(p.vx) <= f) p.vx = 0;
    else p.vx -= Math.sign(p.vx) * f;
  }
  if (p.vx > MAX_RUN) p.vx = MAX_RUN;
  if (p.vx < -MAX_RUN) p.vx = -MAX_RUN;

  // 土狼时间 & 跳跃缓冲：刚离开平台的一瞬间、或落地前 0.12 秒内按过跳都能起跳
  // （看的是「缓冲里还有没有一次没兑现的起跳」，而不是当前这一帧是否刚好按下：
  //  这样按住“跳”开始游戏、或落地前一瞬间点跳，都能正常起跳；一直按着不放则不会自动连跳）
  if (p.onGround) p.coyote = COYOTE_TIME;
  else p.coyote = Math.max(0, p.coyote - dt);
  const jumpPressed = jump && !state.prevJump;
  if (jumpPressed) p.jumpBuffer = JUMP_BUFFER;
  else p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);
  if (p.jumpBuffer > 0 && p.coyote > 0) {
    p.vy = -JUMP_V;
    p.onGround = false;
    p.coyote = 0;
    p.jumpBuffer = 0;
    if (Array.isArray(state.events)) state.events.push('jump');
  }
  // 松开跳跃键提前结束上升，实现“点一下小跳、按住大跳”
  if (!jump && state.prevJump && p.vy < -JUMP_CUT) p.vy = -JUMP_CUT;

  p.vy = Math.min(p.vy + GRAVITY * dt, MAX_FALL);

  p.x += p.vx * dt;
  if (p.x < 0) { p.x = 0; p.vx = 0; }
  collideX(state);
  const maxX = state.level.width * TILE - p.w;
  if (p.x > maxX) { p.x = maxX; p.vx = 0; }

  p.onGround = false;
  p.y += p.vy * dt;
  collideY(state);

  if (p.invuln > 0) p.invuln = Math.max(0, p.invuln - dt);
  if (p.onGround) p.walk += Math.abs(p.vx) * dt;
  state.prevJump = jump;

  // 掉进深坑：身体中心越过屏幕底边就判掉坑（以前要等落到屏幕下方 40 像素的虚空里才判，
  // 看起来就是人物掉出画面一直往下掉）。掉坑后立刻回起点，并在起点显示“掉坑了 -1 命”。
  if (p.y + p.h / 2 > VIEW_H) playerDied(state, 'pit');
}

function stepEnemies(state, dt) {
  for (const e of state.enemies) {
    if (!e.alive) {
      e.deadTimer = Math.max(0, e.deadTimer - dt);
      continue;
    }
    // 离玩家太远的敌人先不动，省一点计算
    if (Math.abs(e.x - state.player.x) > VIEW_W * 1.5) continue;

    const dir = Math.sign(e.vx) || -1;
    const aheadX = dir > 0 ? e.x + e.w + 1 : e.x - 1;
    const aheadCol = Math.floor(aheadX / TILE);
    const midRow = Math.floor((e.y + e.h / 2) / TILE);
    if (isSolid(state, aheadCol, midRow)) e.vx = -e.vx;

    e.vy = Math.min(e.vy + GRAVITY * dt, MAX_FALL);
    e.x += e.vx * dt;
    e.y += e.vy * dt;
    e.onGround = false;

    const row = Math.floor((e.y + e.h - 1) / TILE);
    if (e.vy >= 0) {
      const c1 = Math.floor(e.x / TILE);
      const c2 = Math.floor((e.x + e.w - 1) / TILE);
      if (isSolid(state, c1, row) || isSolid(state, c2, row)) {
        e.y = row * TILE - e.h;
        e.vy = 0;
        e.onGround = true;
      }
    }
    // 走到平台边缘就掉头，不会自己掉进坑里
    if (e.onGround && e.vy === 0) {
      const aheadX2 = Math.sign(e.vx) > 0 ? e.x + e.w + 2 : e.x - 2;
      const belowRow = Math.floor((e.y + e.h + 2) / TILE);
      if (!isSolid(state, Math.floor(aheadX2 / TILE), belowRow)) e.vx = -e.vx;
    }
    // 掉出地图的敌人直接移除
    if (e.y > state.level.rows * TILE + 80) e.alive = false;
  }
}

function checkPickups(state) {
  const p = state.player;
  for (const c of state.coins) {
    if (!c.taken && overlaps(p, c)) {
      c.taken = true;
      state.coinsGot += 1;
      state.score += COIN_SCORE;
      state.popups.push({ x: c.x + c.w / 2, y: c.y - 4, text: `+${COIN_SCORE}`, life: 0.6 });
      if (Array.isArray(state.events)) state.events.push('coin');
    }
  }
  for (const e of state.enemies) {
    if (!e.alive || !overlaps(p, e)) continue;
    const falling = p.vy > 0;
    const fromAbove = p.y + p.h - p.vy / 60 <= e.y + e.h * 0.6;
    if (falling && fromAbove) {
      // 踩扁
      e.alive = false;
      e.deadTimer = 0.45;
      p.y = e.y - p.h;
      p.vy = -STOMP_BOUNCE;
      p.onGround = false;
      state.score += STOMP_SCORE;
      state.popups.push({ x: e.x + e.w / 2, y: e.y - 4, text: `+${STOMP_SCORE}`, life: 0.7 });
      if (Array.isArray(state.events)) state.events.push('stomp');
    } else {
      hurtPlayer(state);
      if (state.status !== 'running') return;
    }
  }
  // 到达旗杆
  const goalX = state.level.goal.x * TILE + 12;
  const goalY = state.level.goal.y * TILE - 6 * TILE;
  if (p.x + p.w >= goalX && p.x <= goalX + 20 && p.y + p.h >= goalY) {
    if (state.status === 'running') {
      state.score += GOAL_SCORE;
      state.popups.push({ x: goalX, y: goalY, text: `+${GOAL_SCORE}`, life: 1.2 });
      state.status = state.levelIndex + 1 >= LEVELS.length ? 'won' : 'clear';
      if (Array.isArray(state.events)) state.events.push('goal');
    }
  }
}

/**
 * 推进一帧。input: { left, right, jump }，jump 表示“按住”。
 * 只在 status === 'running' 时更新。
 */
export function stepAdventure(state, dt, input = {}) {
  if (state.status !== 'running') return;
  dt = Math.min(Math.max(dt, 0), 0.05);
  if (!dt) return;
  state.animTime += dt;

  stepPlayer(state, dt, input);
  if (state.status !== 'running') return;

  stepEnemies(state, dt);
  checkPickups(state);

  for (const pop of state.popups) pop.life -= dt;
  state.popups = state.popups.filter((pop) => pop.life > 0);

  if (state.status === 'running') {
    state.time -= dt;
    if (state.time <= 0) {
      state.time = 0;
      playerDied(state, 'time');
    }
  }

  // 镜头跟随（玩家保持在屏幕左侧 1/3 到中间之间）
  const target = state.player.x + state.player.w / 2 - VIEW_W * 0.42;
  const maxCam = Math.max(0, state.level.width * TILE - VIEW_W);
  state.cameraX = Math.max(0, Math.min(maxCam, target));
}

/* ============================================================
   绘制（全部用简单几何图形自绘）
   ============================================================ */

function drawTile(ctx, ch, x, y, aboveEmpty) {
  if (ch === '#') {
    ctx.fillStyle = '#a86a3d';
    ctx.fillRect(x, y, TILE, TILE);
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.fillRect(x, y + TILE - 6, TILE, 6);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(x + 4, y + 8, 6, 4);
    ctx.fillRect(x + 18, y + 16, 7, 4);
    if (aboveEmpty) {
      ctx.fillStyle = '#5cb85c';
      ctx.fillRect(x, y, TILE, 8);
      ctx.fillStyle = '#79cf74';
      ctx.fillRect(x, y, TILE, 3);
    }
    return;
  }
  if (ch === 'B') {
    ctx.fillStyle = '#c8613a';
    ctx.fillRect(x, y, TILE, TILE);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(x, y + 15, TILE, 2);
    ctx.fillRect(x + 15, y, 2, 15);
    ctx.fillRect(x + 7, y + 17, 2, 15);
    ctx.fillRect(x + 23, y + 17, 2, 15);
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, TILE - 1, TILE - 1);
    return;
  }
  if (ch === '?' || ch === '!') {
    const used = ch === '!';
    ctx.fillStyle = used ? '#9a876a' : '#e2a52e';
    ctx.fillRect(x, y, TILE, TILE);
    ctx.fillStyle = used ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.25)';
    ctx.fillRect(x + 3, y + 3, TILE - 6, 4);
    ctx.fillStyle = used ? '#7c6a52' : '#a86a12';
    ctx.fillRect(x + 2, y + 2, 2, TILE - 4);
    ctx.fillRect(x + TILE - 4, y + 2, 2, TILE - 4);
    ctx.fillRect(x + 2, y + 2, TILE - 4, 2);
    ctx.fillRect(x + 2, y + TILE - 4, TILE - 4, 2);
    if (!used) {
      ctx.fillStyle = '#5a3306';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', x + TILE / 2, y + TILE / 2 + 1);
    }
    return;
  }
  if (ch === '=') {
    ctx.fillStyle = '#7b8bb5';
    ctx.fillRect(x, y, TILE, 10);
    ctx.fillStyle = '#aab7d8';
    ctx.fillRect(x, y, TILE, 3);
    ctx.fillStyle = 'rgba(0,0,0,0.2)';
    ctx.fillRect(x, y + 9, TILE, 2);
  }
}

function drawGoal(ctx, goal, time) {
  const bx = goal.x * TILE + 12;
  const baseY = goal.y * TILE; // 旗杆立在地面表层
  const topY = baseY - 7 * TILE;
  ctx.fillStyle = '#e8e2d2';
  ctx.fillRect(bx - 2, topY, 5, 7 * TILE);
  ctx.fillStyle = '#e3b122';
  ctx.beginPath();
  ctx.arc(bx, topY - 4, 6, 0, Math.PI * 2);
  ctx.fill();
  // 旗子轻轻飘动
  const wave = Math.sin(time * 4) * 3;
  ctx.fillStyle = '#d2483a';
  ctx.beginPath();
  ctx.moveTo(bx + 3, topY + 6);
  ctx.lineTo(bx + 3 + 34, topY + 16 + wave);
  ctx.lineTo(bx + 3, topY + 30);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f4c95d';
  ctx.beginPath();
  ctx.arc(bx + 14, topY + 18 + wave * 0.4, 4, 0, Math.PI * 2);
  ctx.fill();
}

function drawEnemy(ctx, e, time) {
  const x = e.x;
  const y = e.alive ? e.y : e.y + e.h * 0.55;
  const h = e.alive ? e.h : e.h * 0.45;
  const wobble = e.alive ? Math.sin(time * 12 + e.x) * 2 : 0;
  // 身体
  ctx.fillStyle = '#8a4b2a';
  ctx.beginPath();
  ctx.arc(x + e.w / 2, y + h * 0.45, e.w / 2, Math.PI, 0);
  ctx.fill();
  ctx.fillRect(x, y + h * 0.45, e.w, h * 0.55);
  // 眼睛
  if (e.alive) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + 5, y + 8, 6, 8);
    ctx.fillRect(x + e.w - 11, y + 8, 6, 8);
    ctx.fillStyle = '#1a2138';
    ctx.fillRect(x + 8, y + 11, 3, 4);
    ctx.fillRect(x + e.w - 10, y + 11, 3, 4);
  } else {
    ctx.fillStyle = '#1a2138';
    ctx.fillRect(x + 6, y + 6, 6, 2);
    ctx.fillRect(x + e.w - 12, y + 6, 6, 2);
  }
  // 脚
  ctx.fillStyle = '#4f2a16';
  ctx.fillRect(x + 1 + wobble, y + h - 4, 10, 4);
  ctx.fillRect(x + e.w - 11 - wobble, y + h - 4, 10, 4);
}

function drawPlayer(ctx, p, time) {
  // 受伤无敌时闪烁
  if (p.invuln > 0 && Math.floor(time * 14) % 2 === 0) return;
  const x = p.x;
  const y = p.y;
  const f = p.facing;
  const step = p.onGround && Math.abs(p.vx) > 12 ? Math.sin(p.walk * 0.08) * 3 : 0;
  // 影子
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.beginPath();
  ctx.arc(x + p.w / 2, p.y + p.h + 2, 10, 0, Math.PI * 2);
  ctx.fill();
  // 鞋
  ctx.fillStyle = '#4a2b18';
  ctx.fillRect(x + 2 + (step > 0 ? 2 : 0), y + p.h - 5, 9, 5);
  ctx.fillRect(x + p.w - 11 + (step < 0 ? -2 : 0), y + p.h - 5, 9, 5);
  // 背带裤
  ctx.fillStyle = '#2b4fb5';
  ctx.fillRect(x + 3, y + 15, p.w - 6, p.h - 20);
  // 上衣（红）
  ctx.fillStyle = '#d2483a';
  ctx.fillRect(x + 2, y + 11, p.w - 4, 7);
  // 手臂
  ctx.fillRect(f > 0 ? x + p.w - 4 : x, y + 12, 4, 8);
  // 脸
  ctx.fillStyle = '#f2c79a';
  ctx.fillRect(x + 4, y + 4, p.w - 8, 9);
  // 眼睛
  ctx.fillStyle = '#1a2138';
  ctx.fillRect(x + (f > 0 ? p.w - 9 : 6), y + 7, 2, 3);
  // 胡子
  ctx.fillStyle = '#5a3a22';
  ctx.fillRect(x + (f > 0 ? p.w - 12 : 4), y + 11, 8, 2);
  // 红帽子
  ctx.fillStyle = '#d2483a';
  ctx.fillRect(x + 3, y, p.w - 6, 5);
  ctx.fillRect(f > 0 ? x + p.w - 6 : x - 2, y + 3, 8, 3);
  // 帽徽
  ctx.fillStyle = '#fff';
  ctx.fillRect(x + p.w / 2 - 2, y + 1, 4, 3);
}

/** 画一枚金币：外圈描边、径向渐变币面、内圈凹槽、菱形徽记、旋转高光，绕竖轴翻转 + 上下轻浮 */
function drawCoin(ctx, c, t) {
  const cx = c.x + c.w / 2;
  const bob = Math.sin(t * 3 + c.x * 0.04) * 1.6;
  const cy = c.y + c.h / 2 + bob;
  const absX = Math.abs(Math.cos(t * 4.2 + c.x * 0.05 + c.y * 0.03));
  const squash = Math.max(0.22, absX);
  const R = c.h / 2 - 1;

  // 地面上的小影子
  ctx.fillStyle = 'rgba(18, 32, 64, 0.16)';
  ctx.beginPath();
  if (typeof ctx.arc === 'function') ctx.arc(cx, c.y + c.h - 1, 7 * (0.75 + 0.25 * absX), 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  if (typeof ctx.translate === 'function') ctx.translate(cx, cy);
  // 水平压扁，模拟金币绕竖轴翻转
  if (typeof ctx.scale === 'function') ctx.scale(squash, 1);

  // 外圈（深金描边 + 内侧亮边）
  ctx.fillStyle = '#8f5b06';
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#d99a16';
  ctx.beginPath();
  ctx.arc(0, 0, R - 1.3, 0, Math.PI * 2);
  ctx.fill();

  // 币面：中心亮金 → 边缘橙金的径向渐变
  if (typeof ctx.createRadialGradient === 'function') {
    const g = ctx.createRadialGradient(-R * 0.32, -R * 0.36, 1, 0, 0, R);
    g.addColorStop(0, '#fff7b8');
    g.addColorStop(0.45, '#ffd23e');
    g.addColorStop(1, '#e09a12');
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = '#f7c233';
  }
  ctx.beginPath();
  ctx.arc(0, 0, R - 3.2, 0, Math.PI * 2);
  ctx.fill();

  // 内圈凹槽
  if (typeof ctx.stroke === 'function') {
    ctx.strokeStyle = '#b8760c';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, R - 5.2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 中间菱形徽记（外深内浅）
  ctx.fillStyle = '#c98510';
  ctx.beginPath();
  ctx.moveTo(0, -R * 0.5);
  ctx.lineTo(R * 0.4, 0);
  ctx.lineTo(0, R * 0.5);
  ctx.lineTo(-R * 0.4, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffec99';
  ctx.beginPath();
  ctx.moveTo(0, -R * 0.28);
  ctx.lineTo(R * 0.2, 0);
  ctx.lineTo(0, R * 0.28);
  ctx.lineTo(-R * 0.2, 0);
  ctx.closePath();
  ctx.fill();

  // 左上角弧形高光
  if (typeof ctx.stroke === 'function') {
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(0, 0, R - 7, Math.PI * 1.02, Math.PI * 1.42);
    ctx.stroke();
  }
  // 翻转时侧边的厚度亮线
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.fillRect(R - 5.4, -R * 0.42, 1.4, R * 0.84);

  ctx.restore();
}

/** 把游戏画面画到 ctx（逻辑坐标 480×320） */
export function drawAdventure(ctx, state) {
  if (!ctx) return;
  const t = state.animTime || 0;
  // 天空渐变（没有渐变对象时退回纯色）
  if (typeof ctx.createLinearGradient === 'function') {
    const g = ctx.createLinearGradient(0, 0, 0, VIEW_H);
    g.addColorStop(0, '#8ecdf5');
    g.addColorStop(1, '#e6f5ff');
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = '#bfe3ff';
  }
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  const cam = state.cameraX;
  // 远景山丘（视差）
  ctx.fillStyle = '#b5dcb0';
  for (let i = 0; i < 8; i++) {
    const hx = i * 190 - (cam * 0.3) % 190 - 40;
    ctx.beginPath();
    ctx.arc(hx, VIEW_H - 40, 95, Math.PI, 0);
    ctx.fill();
  }
  // 云（视差）
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 10; i++) {
    const cx = ((i * 173 - cam * 0.18) % 1730 + 1730) % 1730 - 120;
    const cy = 30 + (i % 4) * 24;
    ctx.beginPath();
    ctx.arc(cx, cy, 18, 0, Math.PI * 2);
    ctx.arc(cx + 20, cy - 8, 22, 0, Math.PI * 2);
    ctx.arc(cx + 44, cy, 16, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.save();
  if (typeof ctx.translate === 'function') ctx.translate(-Math.round(cam), 0);

  // 方块
  const grid = state.grid;
  const fromCol = Math.max(0, Math.floor(cam / TILE) - 1);
  const toCol = Math.min(state.level.width - 1, Math.ceil((cam + VIEW_W) / TILE) + 1);
  for (let r = 0; r < state.level.rows; r++) {
    for (let c = fromCol; c <= toCol; c++) {
      const ch = grid[r][c];
      if (ch === ' ') continue;
      const above = r === 0 ? ' ' : grid[r - 1][c];
      drawTile(ctx, ch, c * TILE, r * TILE, !SOLID.has(above));
    }
  }

  drawGoal(ctx, state.level.goal, t);

  // 金币（新版：描边圆币 + 径向高光 + 内圈 + 菱形徽记，旋转翻转并上下轻浮）
  for (const c of state.coins) {
    if (c.taken) continue;
    if (c.x + c.w < cam - 20 || c.x > cam + VIEW_W + 20) continue;
    drawCoin(ctx, c, t);
  }

  // 敌人
  for (const e of state.enemies) {
    if (!e.alive && e.deadTimer <= 0) continue;
    if (e.x + e.w < cam - 40 || e.x > cam + VIEW_W + 40) continue;
    drawEnemy(ctx, e, t);
  }

  // 玩家
  drawPlayer(ctx, state.player, t);

  // 飘字
  ctx.font = 'bold 13px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const pop of state.popups) {
    ctx.globalAlpha = Math.min(1, pop.life * 2);
    ctx.fillStyle = '#fff8dc';
    ctx.fillText(pop.text, pop.x + 1, pop.y + 1);
    ctx.fillStyle = pop.text.startsWith('-') ? '#d2483a' : '#23409a';
    ctx.fillText(pop.text, pop.x, pop.y);
  }
  ctx.globalAlpha = 1;

  ctx.restore();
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

function syncAdventureUi() {
  if (!ui) return;
  const { state, els, panel } = ui;
  if ((state.status === 'over' || state.status === 'won') && !ui.overHandled) {
    ui.overHandled = true;
    if (state.score > ui.best) {
      ui.best = state.score;
      ui.newBest = true;
      writeBest(ui.best);
    } else {
      ui.newBest = false;
    }
  }
  if (state.status !== 'over' && state.status !== 'won') ui.overHandled = false;

  els.score.textContent = String(state.score);
  els.coins.textContent = String(state.coinsGot);
  els.lives.textContent = '♥'.repeat(Math.max(0, state.lives)) || '—';
  els.time.textContent = String(Math.max(0, Math.ceil(state.time)));
  els.level.textContent = String(state.levelIndex + 1);
  els.best.textContent = String(ui.best);

  const overlay = els.overlay;
  if (state.status === 'running') {
    overlay.hidden = true;
  } else {
    overlay.hidden = false;
    if (state.status === 'idle') {
      els.overlayTitle.textContent = '红帽冒险';
      els.overlayText.textContent = '一路向右，踩扁小怪、顶开问号块、收集金币，跑到终点旗杆过关。共两关。';
      els.start.textContent = '开始冒险';
    } else if (state.status === 'paused') {
      els.overlayTitle.textContent = '已暂停';
      els.overlayText.textContent = '点“继续冒险”或按 P 键接着玩。';
      els.start.textContent = '继续冒险';
    } else if (state.status === 'clear') {
      const next = LEVELS[state.levelIndex + 1];
      els.overlayTitle.textContent = `通过 ${state.level.name}！`;
      els.overlayText.textContent = `当前得分 ${state.score} 分，金币 ${state.coinsGot} 枚。下一关：${next ? next.name : '通关'}`;
      els.start.textContent = '下一关';
    } else if (state.status === 'won') {
      els.overlayTitle.textContent = '全部通关！';
      els.overlayText.textContent = `最终得分 ${state.score} 分，金币 ${state.coinsGot} 枚${ui.newBest ? '，新纪录！' : `（最高 ${ui.best} 分）`}。`;
      els.start.textContent = '再玩一次';
    } else {
      els.overlayTitle.textContent = '游戏结束';
      els.overlayText.textContent = `三条命用完了，得分 ${state.score} 分${ui.newBest ? '，新纪录！' : `（最高 ${ui.best} 分）`}。`;
      els.start.textContent = '重新开始';
    }
  }
  els.pause.disabled = state.status === 'idle' || state.status === 'over' || state.status === 'won' || state.status === 'clear';
  els.pause.textContent = state.status === 'paused' ? '继续' : '暂停';
}

function redrawAdventure() {
  if (!ui) return;
  drawAdventure(ui.ctx, ui.state);
}

/** 把本帧产生的游戏事件（跳跃、金币、受伤…）交给音乐模块播放音效 */
function drainAdventureEvents() {
  if (!ui || !Array.isArray(ui.state.events) || !ui.state.events.length) return;
  const music = getMusic();
  const events = ui.state.events.splice(0, ui.state.events.length);
  for (const ev of events) music.sfx(ev);
}

/** 根据当前状态开始 / 暂停 / 停止背景音乐 */
function syncAdventureAudio() {
  if (!ui) return;
  const music = getMusic();
  const st = ui.state.status;
  if (ui.panel.hidden || st === 'idle' || st === 'clear' || st === 'won' || st === 'over') {
    music.stop();
  } else if (st === 'paused') {
    music.pause();
  } else if (st === 'running') {
    if (music.current === 'adventure') music.resume();
    else music.play('adventure');
  }
}

function refreshAdventure() {
  redrawAdventure();
  syncAdventureUi();
  syncAdventureAudio();
}

function adventureStartOrResume() {
  if (!ui) return;
  const { state } = ui;
  if (state.status === 'idle' || state.status === 'over' || state.status === 'won') {
    startAdventure(state);
  } else if (state.status === 'paused') {
    state.status = 'running';
  } else if (state.status === 'clear') {
    nextLevel(state);
  }
  refreshAdventure();
}

function adventurePause() {
  if (!ui) return;
  const { state } = ui;
  if (state.status === 'running') state.status = 'paused';
  else if (state.status === 'paused') state.status = 'running';
  refreshAdventure();
}

/** 测试/调试用：读取当前界面状态（没有初始化时返回 null） */
export function adventureDebugState() {
  return ui ? ui.state : null;
}

export function initAdventure() {
  const panel = $('#panel-adventure');
  const canvas = $('#adventureCanvas');
  if (!panel || !canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(VIEW_W * dpr);
  canvas.height = Math.round(VIEW_H * dpr);
  if (ctx && typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ui = {
    panel,
    ctx,
    state: createGameState(),
    best: readBest(),
    newBest: false,
    overHandled: false,
    input: { left: false, right: false, jump: false },
    els: {
      score: $('#advScore'),
      coins: $('#advCoins'),
      lives: $('#advLives'),
      time: $('#advTime'),
      level: $('#advLevel'),
      best: $('#advBest'),
      overlay: $('#advOverlay'),
      overlayTitle: $('#advOverlayTitle'),
      overlayText: $('#advOverlayText'),
      start: $('#advStart'),
      pause: $('#advPause'),
    },
  };

  ui.els.start.addEventListener('click', adventureStartOrResume);
  ui.els.pause.addEventListener('click', adventurePause);

  // 音乐开关（和俄罗斯方块共用同一个静音偏好）
  const musicBtn = $('#advMusic');
  if (musicBtn) musicBtn.addEventListener('click', () => { toggleMusic(); });
  syncMusicButtons();
  document.addEventListener('visibilitychange', () => {
    const music = getMusic();
    if (document.hidden) music.pause();
    else if (ui && !ui.panel.hidden && ui.state.status === 'running') music.resume();
  });

  // 触屏按钮：监听整个控制区（左右键和“跳”键分属不同按钮），按住才动作，松开即停。
  // 每个手指按 pointerId 分别记录来源：一只手按住 ▶ 跑、另一只手点“跳”时，抬起“跳”的手指
  // 不会把向右跑也一起停掉；应用切后台/失焦时全部清空
  const pad = $('.adv-controls');
  const keys = new Set(); // 键盘按住的 left / right / jump
  const pointers = new Map(); // pointerId（鼠标兜底为 'mouse'）-> left / right / jump
  const pointerKey = (e) => (e.pointerId === undefined ? 'mouse' : e.pointerId);
  const syncInput = () => {
    const acts = new Set(pointers.values());
    ui.input.left = keys.has('left') || acts.has('left');
    ui.input.right = keys.has('right') || acts.has('right');
    ui.input.jump = keys.has('jump') || acts.has('jump');
  };
  const releaseAll = () => {
    keys.clear();
    pointers.clear();
    syncInput();
  };
  const padPress = (e) => {
    const btn = e.target.closest('[data-adv]');
    if (!btn) return;
    e.preventDefault();
    const action = btn.dataset.adv;
    // 不在游戏中时，点“跳”等按钮等同于点开始/继续/下一关；按住“跳”开始后会接着起跳
    if (ui.state.status !== 'running') {
      if (action !== 'jump') return;
      adventureStartOrResume();
      if (ui.state.status !== 'running') return;
    }
    pointers.set(pointerKey(e), action);
    syncInput();
  };
  const padRelease = (e) => {
    if (!pointers.delete(pointerKey(e))) return;
    syncInput();
  };
  if (pad) {
    if (typeof window.PointerEvent === 'function') {
      pad.addEventListener('pointerdown', padPress);
      window.addEventListener('pointerup', padRelease);
      window.addEventListener('pointercancel', padRelease);
    } else {
      // 不支持 PointerEvent 的环境：按下/松开用鼠标事件兜底
      pad.addEventListener('mousedown', padPress);
      window.addEventListener('mouseup', padRelease);
    }
  }

  const keyMap = {
    ArrowLeft: 'left', a: 'left', A: 'left',
    ArrowRight: 'right', d: 'right', D: 'right',
    ArrowUp: 'jump', w: 'jump', W: 'jump', ' ': 'jump', k: 'jump', K: 'jump', j: 'jump', J: 'jump',
  };
  document.addEventListener('keydown', (e) => {
    if (!ui) return;
    if (ui.panel.hidden || overlayVisible()) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    if (key === 'p' || key === 'P') {
      e.preventDefault();
      adventurePause();
      return;
    }
    const { state } = ui;
    if ((state.status === 'idle' || state.status === 'over' || state.status === 'won' || state.status === 'clear' || state.status === 'paused')
      && (key === 'Enter' || key === ' ')) {
      // 暂停时按空格只继续，不当作跳跃
      e.preventDefault();
      adventureStartOrResume();
      return;
    }
    if (state.status !== 'running') return;
    const action = keyMap[key];
    if (!action) return;
    e.preventDefault();
    keys.add(action);
    syncInput();
  });
  document.addEventListener('keyup', (e) => {
    if (!ui) return;
    const action = keyMap[e.key];
    if (action && keys.delete(action)) syncInput();
  });
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });

  let last = 0;
  let lastSig = '';
  const loop = (ts) => {
    requestAnimationFrame(loop);
    const dt = last ? Math.min(50, ts - last) : 0;
    last = ts;
    if (!ui) return;
    if (ui.panel.hidden) {
      if (ui.state.status === 'running') {
        ui.state.status = 'paused';
        syncAdventureUi();
      }
      syncAdventureAudio();
      return;
    }
    if (ui.state.status === 'running') {
      stepAdventure(ui.state, dt / 1000, ui.input);
      drainAdventureEvents();
      redrawAdventure();
      syncAdventureAudio();
    }
    const st = ui.state;
    const sig = `${st.status}|${st.score}|${st.coinsGot}|${st.lives}|${st.levelIndex}|${Math.ceil(st.time)}|${st.status === 'over' || st.status === 'won' ? 'end' : ''}`;
    if (sig !== lastSig) {
      lastSig = sig;
      syncAdventureUi();
    }
  };

  refreshAdventure();
  requestAnimationFrame(loop);
}
