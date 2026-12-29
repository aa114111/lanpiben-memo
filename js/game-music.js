// 游戏音乐与音效：用 WebAudio 实时合成（芯片音乐风格的方波 + 三角波），不加载任何音频文件。
// 没有 AudioContext 的环境（例如测试用的 jsdom、部分旧浏览器）会自动降级为无声：所有方法都可以安全调用。
// 浏览器要求音频必须由用户手势触发：只在点击“开始 / 继续 / 操作按钮”、按键盘之后才调用 play / sfx。

export const MUTE_KEY = 'lanpiben.music.muted';
const MASTER_GAIN = 0.55;
const LOOKAHEAD = 0.18; // 提前排程多少秒的音符
const SCHEDULE_MS = 40;

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_RE = /^([A-G])([#b]?)(-?\d)$/;

/** 音名 → 频率（Hz）；'-'、'.' 或空表示休止，返回 0；直接给数字原样返回 */
export function noteFreq(name) {
  if (typeof name === 'number') return name > 0 ? name : 0;
  if (!name || name === '-' || name === '.') return 0;
  const m = NOTE_RE.exec(String(name));
  if (!m) return 0;
  const semi = SEMITONES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const midi = (Number(m[3]) + 1) * 12 + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/* ---------- 两首循环背景音乐（原创旋律，旋律与低音按同一个步长排列） ---------- */

export const TRACKS = {
  // 俄罗斯方块：A 小调，16 分音符步进，64 步一循环（约 7 秒）
  tetris: {
    bpm: 138,
    stepsPerBeat: 4,
    gate: 0.86,
    melody: [
      'E5', '.', 'A4', '.', 'C5', '.', 'E5', 'D5', 'C5', '.', 'B4', '.', 'A4', '.', '.', '.',
      'F4', '.', 'A4', '.', 'C5', '.', 'F5', 'E5', 'D5', '.', 'C5', '.', 'B4', '.', 'G4', '.',
      'A5', '.', 'E5', '.', 'C5', '.', 'E5', 'A5', 'G5', '.', 'E5', '.', 'D5', '.', 'C5', '.',
      'B4', '.', 'D5', '.', 'G5', '.', 'F5', 'E5', 'D5', '.', 'B4', '.', 'A4', '.', 'E4', '.',
    ],
    bass: [
      'A2', '.', '.', '.', 'E2', '.', '.', '.', 'A2', '.', '.', '.', 'E3', '.', '.', '.',
      'F2', '.', '.', '.', 'C3', '.', '.', '.', 'G2', '.', '.', '.', 'D3', '.', '.', '.',
      'A2', '.', '.', '.', 'E2', '.', '.', '.', 'A2', '.', '.', '.', 'E3', '.', '.', '.',
      'G2', '.', '.', '.', 'D3', '.', '.', '.', 'A2', '.', '.', '.', 'E2', '.', '.', '.',
    ],
  },
  // 红帽冒险：C 大调，8 分音符步进，轻快一点（约 8.5 秒一循环）
  adventure: {
    bpm: 118,
    stepsPerBeat: 2,
    gate: 0.8,
    melody: [
      'E5', 'G5', 'C6', 'G5', 'A5', 'G5', 'E5', 'D5',
      'C5', 'E5', 'G5', 'E5', 'F5', 'E5', 'D5', '.',
      'E5', 'G5', 'C6', 'D6', 'E6', 'D6', 'C6', 'G5',
      'A5', 'G5', 'F5', 'E5', 'D5', 'E5', 'C5', '.',
    ],
    bass: [
      'C3', '.', 'G2', '.', 'C3', '.', 'G2', '.',
      'F2', '.', 'C3', '.', 'G2', '.', 'G2', '.',
      'C3', '.', 'G2', '.', 'C3', '.', 'G2', '.',
      'F2', '.', 'G2', '.', 'C3', '.', '.', '.',
    ],
  },
};

/* ---------- 音效：[频率, 延迟秒, 时长秒, 波形, 音量, 滑音终点频率?] ---------- */
export const SFX = {
  // 俄罗斯方块
  move: [[220, 0, 0.035, 'square', 0.10]],
  rotate: [[330, 0, 0.04, 'square', 0.10], [440, 0.03, 0.04, 'square', 0.08]],
  lock: [[150, 0, 0.06, 'triangle', 0.22], [90, 0.02, 0.08, 'square', 0.10]],
  hold: [[392, 0, 0.05, 'square', 0.12], [523.25, 0.045, 0.06, 'square', 0.10]],
  clear1: [[523.25, 0, 0.09, 'square', 0.16], [659.25, 0.07, 0.12, 'square', 0.16]],
  clear2: [[523.25, 0, 0.08, 'square', 0.16], [659.25, 0.06, 0.08, 'square', 0.16], [783.99, 0.12, 0.14, 'square', 0.16]],
  clear3: [[523.25, 0, 0.07, 'square', 0.16], [659.25, 0.05, 0.07, 'square', 0.16], [783.99, 0.10, 0.07, 'square', 0.16], [1046.5, 0.15, 0.16, 'square', 0.18]],
  tetris: [[523.25, 0, 0.08, 'square', 0.18], [659.25, 0.06, 0.08, 'square', 0.18], [783.99, 0.12, 0.08, 'square', 0.18], [1046.5, 0.18, 0.10, 'square', 0.2], [1318.51, 0.24, 0.22, 'square', 0.2], [1568, 0.3, 0.26, 'triangle', 0.18]],
  tspin: [[440, 0, 0.08, 'triangle', 0.2], [660, 0.07, 0.08, 'triangle', 0.2], [880, 0.14, 0.2, 'square', 0.18], [1100, 0.2, 0.22, 'square', 0.18]],
  levelup: [[440, 0, 0.07, 'square', 0.16], [554.37, 0.07, 0.07, 'square', 0.16], [659.25, 0.14, 0.07, 'square', 0.16], [880, 0.21, 0.2, 'square', 0.18]],
  over: [[392, 0, 0.16, 'triangle', 0.2], [329.63, 0.14, 0.16, 'triangle', 0.2], [261.63, 0.28, 0.16, 'triangle', 0.2], [196, 0.42, 0.4, 'square', 0.18]],
  // 红帽冒险
  jump: [[300, 0, 0.14, 'square', 0.14, 660]],
  coin: [[987.77, 0, 0.07, 'square', 0.16], [1318.51, 0.07, 0.16, 'square', 0.16]],
  stomp: [[240, 0, 0.05, 'square', 0.2, 90], [660, 0.05, 0.08, 'triangle', 0.14]],
  hurt: [[440, 0, 0.1, 'sawtooth', 0.16, 160], [220, 0.09, 0.18, 'square', 0.14, 90]],
  die: [[523.25, 0, 0.1, 'square', 0.16], [392, 0.1, 0.1, 'square', 0.16], [329.63, 0.2, 0.1, 'square', 0.16], [261.63, 0.3, 0.12, 'square', 0.16], [196, 0.42, 0.3, 'triangle', 0.18]],
  goal: [[523.25, 0, 0.1, 'square', 0.16], [659.25, 0.1, 0.1, 'square', 0.16], [783.99, 0.2, 0.1, 'square', 0.16], [1046.5, 0.3, 0.3, 'square', 0.18], [783.99, 0.42, 0.1, 'square', 0.16], [1046.5, 0.52, 0.4, 'triangle', 0.18]],
  pause: [[440, 0, 0.06, 'triangle', 0.12], [330, 0.06, 0.1, 'triangle', 0.12]],
  start: [[392, 0, 0.08, 'square', 0.14], [523.25, 0.08, 0.08, 'square', 0.14], [659.25, 0.16, 0.14, 'square', 0.16]],
};

export function readMuted() {
  try {
    const v = localStorage.getItem(MUTE_KEY);
    return v === '1' || v === 'true';
  } catch (_) {
    return false;
  }
}

export function writeMuted(muted) {
  try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (_) { /* 忽略 */ }
}

/** 在 WebAudio 目标上安排一个带包络的单音 */
function tone(ctx, dest, freq, at, dur, wave, peak, slideTo) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = wave;
  if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') osc.frequency.setValueAtTime(freq, at);
  else if (osc.frequency) osc.frequency.value = freq;
  if (slideTo && osc.frequency && typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), at + dur);
  }
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.linearRampToValueAtTime(peak, at + 0.008);
  if (typeof gain.gain.exponentialRampToValueAtTime === 'function') gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  else gain.gain.value = 0;
  osc.connect(gain);
  gain.connect(dest);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

/**
 * 创建音乐控制器（同一页面用 getMusic() 共享一个）。
 * 方法：play(name) / stop() / pause() / resume() / sfx(name) / setMuted(bool) / isMuted() / isPlaying() / isSupported()
 */
export function createMusic(win = globalThis) {
  let ctx = null;
  let master = null;
  let timer = null;
  let trackName = null;
  let step = 0;
  let nextTime = 0;
  let muted = readMuted();

  const getAC = () => (win && (win.AudioContext || win.webkitAudioContext)) || null;
  const supported = () => typeof getAC() === 'function';
  const stepDurOf = (tr) => 60 / tr.bpm / tr.stepsPerBeat;

  function ensure() {
    if (ctx) return ctx;
    const AC = getAC();
    if (typeof AC !== 'function') return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : MASTER_GAIN;
      master.connect(ctx.destination);
    } catch (_) {
      ctx = null;
      master = null;
    }
    return ctx;
  }

  function wake() {
    if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) { /* 忽略 */ }
    }
  }

  function clearTimer() {
    if (timer !== null) {
      try { win.clearInterval(timer); } catch (_) { /* 忽略 */ }
      timer = null;
    }
  }

  function setTimer() {
    if (timer !== null) return;
    timer = win.setInterval(tick, SCHEDULE_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function scheduleStep(name, s, at) {
    const tr = TRACKS[name];
    const dur = stepDurOf(tr) * tr.gate;
    const m = tr.melody[s % tr.melody.length];
    if (m !== '.' && m !== '-') {
      const f = noteFreq(m);
      if (f) tone(ctx, master, f, at, dur, 'square', 0.16);
    }
    const b = tr.bass[s % tr.bass.length];
    if (b !== '.' && b !== '-') {
      const f = noteFreq(b);
      if (f) tone(ctx, master, f, at, Math.min(dur * 1.7, 0.5), 'triangle', 0.24);
    }
  }

  function tick() {
    if (!ctx || !trackName || muted || !master) return;
    const tr = TRACKS[trackName];
    const dur = stepDurOf(tr);
    // 页面切到后台再回来，时间戳可能跳变：重新对齐，避免一次排出一大串音符
    if (nextTime < ctx.currentTime - 0.5) nextTime = ctx.currentTime + 0.05;
    const horizon = ctx.currentTime + LOOKAHEAD;
    let guard = 0;
    while (nextTime < horizon && guard < 48) {
      scheduleStep(trackName, step, nextTime);
      step += 1;
      nextTime += dur;
      guard += 1;
    }
  }

  /** 从头开始播放某首背景音乐（静音时只记住曲目，不发声） */
  function play(name) {
    if (!TRACKS[name]) return false;
    ensure();
    if (trackName !== name) step = 0;
    trackName = name;
    if (!ctx || muted) return false;
    wake();
    if (timer !== null) return true;
    nextTime = ctx.currentTime + 0.06;
    tick();
    setTimer();
    return true;
  }

  /** 完全停止并忘掉当前曲目 */
  function stop() {
    clearTimer();
    trackName = null;
    step = 0;
  }

  /** 暂停（保留曲目和进度），恢复用 resume() */
  function pause() {
    clearTimer();
  }

  function resume() {
    if (!ctx || !trackName || muted) return false;
    wake();
    if (timer !== null) return true;
    nextTime = Math.max(nextTime, ctx.currentTime + 0.05);
    tick();
    setTimer();
    return true;
  }

  function isPlaying() {
    return timer !== null && !!trackName && !muted;
  }

  function setMuted(value) {
    muted = !!value;
    writeMuted(muted);
    if (master) master.gain.value = muted ? 0 : MASTER_GAIN;
    if (muted) clearTimer();
    else if (trackName && ctx) resume();
    syncMusicButtons();
    return muted;
  }

  function sfx(name) {
    const spec = SFX[name];
    if (!spec || muted) return false;
    if (!ensure() || !ctx || !master) return false;
    wake();
    const t0 = ctx.currentTime + 0.01;
    for (const [freq, delay, dur, wave, peak, slideTo] of spec) {
      try {
        tone(ctx, master, freq, t0 + delay, dur, wave, peak, slideTo || 0);
      } catch (_) { /* 单个音效失败不影响游戏 */ }
    }
    return true;
  }

  return {
    play,
    stop,
    pause,
    resume,
    sfx,
    setMuted,
    isMuted: () => muted,
    isPlaying,
    isSupported: supported,
    get current() { return trackName; },
    _debug: () => ({ hasCtx: !!ctx, timer: timer !== null, track: trackName, step }),
  };
}

let shared = null;

/** 页面里共享的音乐控制器（第一次调用时创建） */
export function getMusic() {
  if (!shared) shared = createMusic(globalThis);
  return shared;
}

/** 切换静音，并把所有带 data-music-toggle 的按钮文字同步过去 */
export function toggleMusic() {
  const m = getMusic();
  return m.setMuted(!m.isMuted());
}

export function syncMusicButtons() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  const muted = getMusic().isMuted();
  for (const btn of document.querySelectorAll('[data-music-toggle]')) {
    const label = btn.querySelector ? btn.querySelector('span') : null;
    if (label) label.textContent = muted ? '音乐 关' : '音乐 开';
    else btn.textContent = muted ? '音乐 关' : '音乐 开';
    if (btn.setAttribute) {
      btn.setAttribute('aria-pressed', muted ? 'false' : 'true');
      if (btn.classList) btn.classList.toggle('is-muted', muted);
    }
  }
}
