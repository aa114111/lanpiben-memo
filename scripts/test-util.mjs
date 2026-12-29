// 导出工具 & 音频格式识别测试：
// 重点验证 APK 里的“原生导出”路径（Filesystem 写入缓存 → 系统分享面板）、取消与失败回退，
// 以及浏览器里的系统分享 / 直接下载回退；顺带验证新增音频格式的 MIME 识别。
// 运行：node scripts/test-util.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');

let failed = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.error(`  ✗ ${label}`); failed++; }
}

const problems = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (err) => { if (!/Not implemented/.test(err.message)) problems.push(err.message); });
vc.on('error', (...args) => problems.push(args.join(' ')));

const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
window.scrollTo = () => {};
globalThis.window = window;
globalThis.document = window.document;
globalThis.location = window.location;
globalThis.Event = window.Event;
globalThis.HTMLElement = window.HTMLElement;
globalThis.FileReader = window.FileReader;
globalThis.File = window.File;

// 记录“浏览器下载”而不是真的去点链接（util.js 里的 URL 是 Node 的全局 URL，两边都要替换）
const downloads = [];
const fakeCreate = () => 'blob:mock-export';
const fakeRevoke = () => {};
window.URL.createObjectURL = fakeCreate;
window.URL.revokeObjectURL = fakeRevoke;
globalThis.URL.createObjectURL = fakeCreate;
globalThis.URL.revokeObjectURL = fakeRevoke;
window.HTMLAnchorElement.prototype.click = function () {
  downloads.push({ href: this.href, download: this.download });
};

// 可控的 navigator（有的测试需要模拟浏览器系统分享）
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
function setNavigator(value) {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
}
setNavigator({});

const { shareOrDownload, safeFileName } = await import(pathToFileURL(join(ROOT, 'js', 'util.js')).href);
const { MIME_BY_EXT, guessMime, extForMime } = await import(pathToFileURL(join(ROOT, 'js', 'media.js')).href);

const blob = (text = 'hello', type = 'text/plain') => new window.Blob([text], { type });
const setCapacitor = (cap) => { window.Capacitor = cap; };
const resetDownloads = () => { downloads.length = 0; };

/* ---------- 文件名 ---------- */
console.log('文件名清理');
check('去掉 Windows/Android 文件名里不允许的字符', safeFileName('涂鸦 今天 10:30?.png') === '涂鸦 今天 10_30_.png');
check('路径分隔符换成下划线', safeFileName('a/b\\c:d*e"f<g>h|i') === 'a_b_c_d_e_f_g_h_i');
check('去掉控制字符和首尾空格', safeFileName('  a\tb\nc  ') === 'a_b_c');
check('空名称有兜底', safeFileName('') === 'file' && safeFileName(null) === 'file' && safeFileName('   ') === 'file');

/* ---------- 浏览器路径 ---------- */
console.log('普通浏览器：直接下载 / 系统分享');
setCapacitor(undefined);
resetDownloads();
let r = await shareOrDownload(blob('abc', 'text/plain'), '我的:笔记.txt', '笔记');
check('没有 Capacitor 时走浏览器下载并返回 downloaded', r === 'downloaded' && downloads.length === 1 && downloads[0].download === '我的_笔记.txt' && downloads[0].href === 'blob:mock-export');
check('下载链接用完会被移除', window.document.querySelectorAll('a[download]').length === 0);

setNavigator({ canShare: () => true, share: async () => {} });
resetDownloads();
r = await shareOrDownload(blob('abc', 'text/plain'), '分享.txt', '标题');
check('浏览器支持系统分享时调用 navigator.share 且不下载', r === 'shared' && downloads.length === 0);

setNavigator({ canShare: () => true, share: async () => { const e = new Error('用户取消'); e.name = 'AbortError'; throw e; } });
resetDownloads();
r = await shareOrDownload(blob('abc', 'text/plain'), '分享.txt', '标题');
check('用户在系统分享里取消返回 cancelled，不再触发下载', r === 'cancelled' && downloads.length === 0);

setNavigator({ canShare: () => true, share: async () => { throw new Error('分享不可用'); } });
resetDownloads();
r = await shareOrDownload(blob('abc', 'text/plain'), '分享.txt', '标题');
check('系统分享出错时回退为下载', r === 'downloaded' && downloads.length === 1 && downloads[0].download === '分享.txt');
setNavigator({});

/* ---------- APK 原生路径 ---------- */
console.log('APK（Capacitor）：写入缓存再交给系统分享');
const calls = { writeFile: [], share: [] };
let writeImpl = async (opts) => ({ uri: `file:///cache/${opts.path}` });
let shareImpl = async () => {};
setCapacitor({
  isNativePlatform: () => true,
  Plugins: {
    Filesystem: { writeFile: async (opts) => { calls.writeFile.push(opts); return writeImpl(opts); } },
    Share: { share: async (opts) => { calls.share.push(opts); return shareImpl(opts); } },
  },
});

resetDownloads();
r = await shareOrDownload(blob('abc', 'image/png'), '涂鸦:今天?.png', '涂鸦');
check('原生分享成功返回 shared 且不触发浏览器下载', r === 'shared' && downloads.length === 0);
check('先写入 CACHE 目录，文件名已清理', calls.writeFile.length === 1 && calls.writeFile[0].directory === 'CACHE' && calls.writeFile[0].path === '涂鸦_今天_.png');
check('写入内容是 base64 编码的数据', calls.writeFile[0].data === 'YWJj');
check('再把缓存文件的 uri 交给系统分享面板', calls.share.length === 1 && calls.share[0].files.length === 1 && calls.share[0].files[0] === 'file:///cache/涂鸦_今天_.png' && calls.share[0].title === '涂鸦');
check('不会误走浏览器下载', downloads.length === 0);

// 取消分享
calls.writeFile.length = 0; calls.share.length = 0; resetDownloads();
shareImpl = async () => { throw new Error('Share canceled'); };
r = await shareOrDownload(blob('abc', 'image/png'), '涂鸦.png', '涂鸦');
check('用户在系统分享里取消（Share canceled）返回 cancelled', r === 'cancelled' && calls.writeFile.length === 1 && calls.share.length === 1);
check('取消后不再触发浏览器下载', downloads.length === 0);

// 中文“取消”提示
calls.writeFile.length = 0; calls.share.length = 0;
shareImpl = async () => { throw new Error('用户取消了分享'); };
r = await shareOrDownload(blob('abc', 'image/png'), '涂鸦.png', '涂鸦');
check('错误信息是“取消”时同样返回 cancelled', r === 'cancelled' && downloads.length === 0);

// 其它错误：回退浏览器下载
calls.writeFile.length = 0; calls.share.length = 0; resetDownloads();
shareImpl = async () => { throw new Error('没有可用的分享应用'); };
const origWarn = console.warn;
console.warn = () => {};
r = await shareOrDownload(blob('abc', 'image/png'), '涂鸦.png', '涂鸦');
console.warn = origWarn;
check('原生分享失败（非取消）时回退为浏览器下载', r === 'downloaded' && downloads.length === 1 && downloads[0].download === '涂鸦.png');

// 写文件就失败：回退
calls.writeFile.length = 0; calls.share.length = 0; resetDownloads();
writeImpl = async () => { throw new Error('磁盘已满'); };
console.warn = () => {};
r = await shareOrDownload(blob('abc', 'image/png'), '涂鸦.png', '涂鸦');
console.warn = origWarn;
check('写入缓存失败时回退为浏览器下载（不会卡住）', r === 'downloaded' && calls.writeFile.length === 1 && calls.share.length === 0 && downloads.length === 1);
writeImpl = async (opts) => ({ uri: `file:///cache/${opts.path}` });
shareImpl = async () => {};

// 原生平台但缺少插件：直接走浏览器逻辑
setCapacitor({ isNativePlatform: () => true, Plugins: {} });
resetDownloads();
r = await shareOrDownload(blob('abc', 'text/plain'), '回退.txt', '标题');
check('原生平台缺少 Filesystem/Share 插件时自动回退', r === 'downloaded' && downloads.length === 1 && downloads[0].download === '回退.txt');

// isNativePlatform=false（普通浏览器却带了 Capacitor 运行时）
setCapacitor({ isNativePlatform: () => false, Plugins: { Filesystem: {}, Share: {} } });
resetDownloads();
r = await shareOrDownload(blob('abc', 'text/plain'), '网页.txt', '标题');
check('isNativePlatform() 为 false 时不走原生插件', r === 'downloaded' && downloads.length === 1 && downloads[0].download === '网页.txt');
setCapacitor(undefined);

/* ---------- 更多音频格式 ---------- */
console.log('音频格式识别');
check('MP3 / M4A / AAC / WAV / FLAC / OGG / Opus / WebM / 3GP / AMR 都认识',
  guessMime('a.mp3') === 'audio/mpeg' && guessMime('a.m4a') === 'audio/mp4' && guessMime('a.aac') === 'audio/aac'
  && guessMime('a.wav') === 'audio/wav' && guessMime('a.flac') === 'audio/flac' && guessMime('a.ogg') === 'audio/ogg'
  && guessMime('a.opus') === 'audio/ogg' && guessMime('a.webm') === 'audio/webm' && guessMime('a.3gp') === 'audio/3gpp'
  && guessMime('a.amr') === 'audio/amr');
check('大写扩展名也认识', guessMime('录音.MP3') === 'audio/mpeg' && guessMime('歌.M4A') === 'audio/mp4');
check('M4B / MKA / MP2 / WAVE 等别名也支持', guessMime('书.m4b') === 'audio/mp4' && guessMime('x.mka') === 'audio/x-matroska' && guessMime('x.mp2') === 'audio/mpeg' && guessMime('x.oga') === 'audio/ogg' && guessMime('x.wave') === 'audio/wav');
check('未知或不支持的格式返回空字符串', guessMime('a.wma') === '' && guessMime('a.mid') === '' && guessMime('没有扩展名') === '' && guessMime('') === '');
check('extForMime 反向映射正确', extForMime('audio/mpeg') === 'mp3' && extForMime('audio/mp4') === 'm4a' && extForMime('audio/x-matroska') === 'mka' && extForMime('audio/3gpp') === '3gp' && extForMime('audio/amr') === 'amr' && extForMime('audio/webm') === 'webm');
check('extForMime 不认识的返回 audio', extForMime('video/x-ms-wmv') === 'audio' && extForMime('') === 'audio');
check('MIME_BY_EXT 表里每个值都能被 extForMime 认出来', Object.values(MIME_BY_EXT).every((m) => extForMime(m) !== 'audio'));

check('页面没有脚本报错', problems.length === 0);
if (problems.length) console.error(problems);

if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator);
console.log(failed ? `\n导出与格式测试失败：${failed} 项` : '\n导出与格式测试全部通过');
process.exit(failed ? 1 : 0);
