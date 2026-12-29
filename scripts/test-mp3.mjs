// 用真实的 vendor/lame.min.js 验证 PCM → MP3 编码（解码部分依赖浏览器 Web Audio，不在这里测）。
// 运行：node scripts/test-mp3.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 在纯 Node 里加载浏览器版的 lamejs（它只是定义并调用一个函数）
const lameSource = readFileSync(join(ROOT, 'vendor', 'lame.min.js'), 'utf8');
const lame = new Function(`${lameSource}; return lamejs;`)();
globalThis.window = { lamejs: lame };

const { encodePcm } = await import('../js/mp3.js');

function assert(cond, msg) {
  if (!cond) { console.error(`✗ ${msg}`); process.exitCode = 1; return; }
  console.log(`✓ ${msg}`);
}

// 1 秒 440Hz 正弦波（44.1kHz 单声道）
const rate = 44100;
const mono = new Float32Array(rate);
for (let i = 0; i < rate; i++) mono[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / rate);

let lastProgress = 0;
const { blob, duration } = await encodePcm(lame, mono, rate, 128, (p) => { lastProgress = p; });
const bytes = new Uint8Array(await blob.arrayBuffer());

assert(blob.type === 'audio/mpeg', '输出 Blob 类型为 audio/mpeg');
assert(Math.abs(duration - 1) < 1e-6, '时长计算约为 1 秒');

const expectedBytes = (128 * 1000 / 8) * 1; // 128kbps × 1s
assert(bytes.length > expectedBytes * 0.85 && bytes.length < expectedBytes * 1.35,
  `文件大小合理（${bytes.length} 字节，128kbps 约 ${Math.round(expectedBytes)} 字节）`);

// MP3 帧同步字：0xFF 后跟 0xE0 掩码，或 ID3 头
const hasId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
const hasSync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
assert(hasId3 || hasSync, `输出以 MP3 帧头或 ID3 标签开头（0x${bytes[0].toString(16)} 0x${bytes[1].toString(16)}）`);
assert(lastProgress === 1, '进度回调最终到 100%');

// 更长的音频 + 48kHz，覆盖多批分块和另一种采样率
const long = new Float32Array(48000 * 3);
for (let i = 0; i < long.length; i++) long[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / 48000);
const r2 = await encodePcm(lame, long, 48000, 96);
assert(r2.blob.size > 30000, `3 秒 48kHz 96kbps 编码成功（${r2.blob.size} 字节）`);

console.log(process.exitCode ? '\nMP3 编码测试失败' : '\nMP3 编码测试全部通过');
