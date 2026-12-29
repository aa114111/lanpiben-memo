// 离线缓存：网络优先，失败时用缓存。改了静态文件后把 CACHE 版本号加一。
const CACHE = 'lanpiben-v14';

const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/app.js',
  'js/util.js',
  'js/db.js',
  'js/player.js',
  'js/notes.js',
  'js/media.js',
  'js/mp3.js',
  'js/vault.js',
  'js/calc.js',
  'js/todo.js',
  'js/ledger.js',
  'js/days.js',
  'js/sketch.js',
  'js/alarm.js',
  'js/backup.js',
  'js/shell.js',
  'js/ksu.js',
  'js/fanggeji.js',
  'js/fanggeji-files.js',
  'js/tetris.js',
  'js/platformer.js',
  'js/game-music.js',
  'vendor/lame.min.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req)
        .then((hit) => hit || (req.mode === 'navigate' ? caches.match('index.html') : undefined))),
  );
});
