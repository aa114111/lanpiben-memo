// 入口：分区切换、日期、各模块初始化、离线缓存注册

import { $, $$ } from './util.js';
import { initNotes, noteTitleById, openNoteById } from './notes.js';
import { initMedia } from './media.js';
import { initVault } from './vault.js';
import { initCalc } from './calc.js';
import { initTodo } from './todo.js';
import { initLedger } from './ledger.js';
import { initDays } from './days.js';
import { initSketch } from './sketch.js';
import { initAlarm } from './alarm.js';
import { initBackup } from './backup.js';
import { initShell } from './shell.js';
import { initKsu } from './ksu.js';
import { initTetris } from './tetris.js';
import { initAdventure } from './platformer.js';
import { initFanggeji } from './fanggeji.js';

const TABS = ['notes', 'todo', 'record', 'music', 'vault', 'calc', 'ledger', 'days', 'alarm', 'sketch', 'shell', 'ksu', 'tetris', 'adventure'];

function switchTab(name) {
  if (!TABS.includes(name)) return;
  $$('.tab').forEach((tab) => {
    const on = tab.dataset.tab === name;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $$('.panel').forEach((panel) => {
    const on = panel.id === `panel-${name}`;
    panel.hidden = !on;
    panel.classList.toggle('is-active', on);
  });
  try {
    history.replaceState(null, '', `#${name}`);
  } catch (_) { /* 某些 WebView 不允许，忽略 */ }
  window.scrollTo(0, 0);
  // 通知按需加载的分区（比如“模块”分区切过去时才读取 KSU 模块，避免一打开应用就弹 su 授权框）
  try {
    window.dispatchEvent(new CustomEvent('lbp:tab', { detail: { name } }));
  } catch (_) { /* 很旧的 WebView 没有 CustomEvent 时忽略 */ }
}

function initTabs() {
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
  // 左右方向键切换分区（键盘可达性）
  $('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const current = TABS.indexOf($('.tab.is-active').dataset.tab);
    const next = TABS[(current + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    switchTab(next);
    $(`.tab[data-tab="${next}"]`).focus();
  });
  const fromHash = location.hash.replace('#', '');
  if (TABS.includes(fromHash)) switchTab(fromHash);
}

function initToday() {
  const now = new Date();
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  $('#todayLine').textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · 星期${week}`;
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const host = location.hostname;
  // 预览/调试宿主上跳过，避免缓存旧文件干扰开发；正式域名和 APK 内会启用
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.freecode.page')
    || host.endsWith('.freecode.sh') || host.endsWith('.workers.dev')) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('离线缓存注册失败', err));
  });
}

async function boot() {
  initToday();
  initTabs();
  const results = await Promise.allSettled([
    initNotes({ goToTab: switchTab }),
    initMedia({ goToTab: switchTab }),
    initVault(),
    initCalc(),
    initTodo({ openNote: openNoteById, getNoteTitle: noteTitleById }),
    initLedger(),
    initDays(),
    initSketch(),
    initAlarm(),
    initBackup(),
    initShell(),
    initKsu(),
    initFanggeji(),
    initTetris(),
    initAdventure(),
  ]);
  for (const r of results) {
    if (r.status === 'rejected') console.error('模块初始化失败', r.reason);
  }
  registerServiceWorker();
}

boot();

window.addEventListener('unhandledrejection', (e) => {
  console.error('未处理的异步错误', e.reason);
});
