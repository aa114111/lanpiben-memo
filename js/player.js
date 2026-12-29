// 全局唯一的音频播放器。录音和 MP3 共用它，保证同一时间只响一个。

let audio = null;
let current = null; // { kind, id, name, url }
const listeners = new Set();
let rafId = 0;

function ensureAudio() {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'metadata';
  audio.addEventListener('play', () => { emit('state'); startTick(); });
  audio.addEventListener('pause', () => { emit('state'); stopTick(); });
  audio.addEventListener('ended', () => {
    stopTick();
    try { audio.currentTime = 0; } catch (_) { /* 忽略 */ }
    emit('ended');
    emit('state');
  });
  audio.addEventListener('loadedmetadata', () => emit('meta'));
  audio.addEventListener('durationchange', () => emit('meta'));
  audio.addEventListener('timeupdate', () => { if (audio.paused) emit('time'); });
  audio.addEventListener('error', () => {
    if (!current) return;
    stop();
    emit('error');
  });
  return audio;
}

function state() {
  const playing = !!current && !!audio && !audio.paused && !audio.ended;
  return {
    kind: current ? current.kind : null,
    id: current ? current.id : null,
    name: current ? current.name : null,
    playing,
    time: current && audio ? audio.currentTime || 0 : 0,
    duration: current && audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0,
  };
}

function emit(type) {
  const payload = { type, ...state() };
  for (const fn of listeners) {
    try { fn(payload); } catch (err) { console.error(err); }
  }
}

function startTick() {
  stopTick();
  const loop = () => {
    emit('time');
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}

function stopTick() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/** 订阅播放器事件：type 为 state / meta / time / ended / error */
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() {
  return state();
}

/** 播放某一项（若正在播别的，先停掉） */
export async function play(kind, item) {
  const a = ensureAudio();
  if (current && (current.kind !== kind || current.id !== item.id)) {
    stop();
  }
  if (!current) {
    const url = URL.createObjectURL(item.blob);
    current = { kind, id: item.id, name: item.name, url };
    a.src = url;
  }
  try {
    await a.play();
  } catch (err) {
    if (err && err.name === 'AbortError') return; // 被打断，不算错误
    stop();
    emit('error');
  }
}

export function pause() {
  if (audio && current) audio.pause();
}

export async function toggle(kind, item) {
  if (current && current.kind === kind && current.id === item.id) {
    if (audio.paused || audio.ended) {
      try { await audio.play(); } catch (err) {
        if (!err || err.name !== 'AbortError') {
          stop();
          emit('error');
        }
      }
    } else {
      audio.pause();
    }
    return;
  }
  await play(kind, item);
}

/** 完全停止并释放当前音频 */
export function stop() {
  stopTick();
  if (audio) {
    try { audio.pause(); } catch (_) { /* 忽略 */ }
    audio.removeAttribute('src');
    try { audio.load(); } catch (_) { /* 忽略 */ }
  }
  if (current) {
    URL.revokeObjectURL(current.url);
    current = null;
  }
  emit('state');
}

/** 跳到 0~1 的比例位置 */
export function seek(fraction) {
  if (!audio || !current) return;
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const f = Math.min(1, Math.max(0, Number(fraction) || 0));
  audio.currentTime = f * audio.duration;
  emit('time');
}
