// 把网页文件复制到 www/，供 Capacitor 打进 APK。
// 运行：node scripts/copy-www.mjs
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'www');

// 注意：android-native/ 是给 patch-android.mjs 用的原生源码，不属于网页资源，不复制进 www/。
const ITEMS = [
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'sw.js',
  'js',
  'vendor',
  'icons',
];

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const item of ITEMS) {
  cpSync(join(ROOT, item), join(OUT, item), { recursive: true });
}
console.log(`已复制网页文件到 ${OUT}`);
