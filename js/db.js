// IndexedDB 封装：notes / recordings / tracks / vault / todos / ledger / countdowns / sketches / alarms

const DB_NAME = 'lanpiben';
const DB_VERSION = 3;
const STORES = ['notes', 'recordings', 'tracks', 'vault', 'todos', 'ledger', 'countdowns', 'sketches', 'alarms'];

let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('此浏览器不支持本地数据库'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: 'id' });
          }
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('打开本地数据库失败'));
      req.onblocked = () => reject(new Error('本地数据库被其它页面占用'));
    });
  }
  return dbPromise;
}

function run(store, mode, action) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('数据库操作被中止'));
  }));
}

export function put(store, value) {
  return run(store, 'readwrite', (s) => s.put(value));
}

export function get(store, id) {
  return run(store, 'readonly', (s) => s.get(id));
}

export function del(store, id) {
  return run(store, 'readwrite', (s) => s.delete(id));
}

export function all(store) {
  return run(store, 'readonly', (s) => s.getAll());
}

export function clear(store) {
  return run(store, 'readwrite', (s) => s.clear());
}
