// 把录音（webm/opus、m4a 等浏览器能解码的格式）转成真正的 MP3 文件。
// 解码用 Web Audio，编码用打包在本地的 lamejs（vendor/lame.min.js，LGPL）。

const SUPPORTED_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

let lamePromise = null;

export function canEncodeMp3() {
  return !!(window.AudioContext || window.webkitAudioContext);
}

function loadLame() {
  if (window.lamejs) return Promise.resolve(window.lamejs);
  if (!lamePromise) {
    lamePromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('vendor/lame.min.js', document.baseURI).href;
      script.onload = () => {
        if (window.lamejs) resolve(window.lamejs);
        else reject(new Error('MP3 编码器没有正确加载'));
      };
      script.onerror = () => reject(new Error('找不到 MP3 编码器文件'));
      document.head.appendChild(script);
    }).catch((err) => {
      lamePromise = null;
      throw err;
    });
  }
  return lamePromise;
}

async function decode(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  try {
    const data = await blob.arrayBuffer();
    return await new Promise((resolve, reject) => {
      // 回调写法兼容较老的 WebView
      const ret = ctx.decodeAudioData(data, resolve, reject);
      if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
    });
  } finally {
    try { ctx.close(); } catch (_) { /* 忽略 */ }
  }
}

/** 采样率不被 MP3 支持时，重采样到 44.1kHz 单声道 */
async function resample(buffer) {
  const targetRate = 44100;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const length = Math.max(1, Math.ceil(buffer.duration * targetRate));
  const off = new OAC(1, length, targetRate);
  const src = off.createBufferSource();
  src.buffer = buffer;
  src.connect(off.destination);
  src.start(0);
  return off.startRendering();
}

function toMono(buffer) {
  const channels = buffer.numberOfChannels;
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) mono[i] += data[i] / channels;
  }
  return mono;
}

/**
 * @param {Blob} blob 原始录音
 * @param {(ratio:number)=>void} onProgress 0~1
 * @param {number} kbps 码率，默认 128
 * @returns {Promise<{blob: Blob, duration: number}>}
 */
export async function convertToMp3(blob, onProgress = () => {}, kbps = 128) {
  if (!canEncodeMp3()) throw new Error('当前环境不支持音频转换');

  let buffer;
  try {
    buffer = await decode(blob);
  } catch (_) {
    throw new Error('无法解码这段录音');
  }
  if (!buffer || !buffer.length) throw new Error('录音内容为空');

  if (!SUPPORTED_RATES.includes(buffer.sampleRate)) {
    buffer = await resample(buffer);
  }

  const lame = await loadLame();
  return encodePcm(lame, toMono(buffer), buffer.sampleRate, kbps, onProgress);
}

/**
 * 把单声道 Float32 PCM 编码成 MP3（不含解码步骤，方便单独测试）。
 * @param {object} lame lamejs 对象
 * @param {Float32Array} mono -1~1 的采样
 * @param {number} sampleRate 支持的采样率（8000~48000 的常见值）
 * @param {number} kbps 码率
 * @param {(ratio:number)=>void} onProgress
 */
export async function encodePcm(lame, mono, sampleRate, kbps = 128, onProgress = () => {}) {
  const length = mono.length;
  const encoder = new lame.Mp3Encoder(1, sampleRate, kbps);
  const chunks = [];
  const BLOCK = 1152 * 48; // 每批约 1.25 秒音频，批间让出主线程

  for (let start = 0; start < length; start += BLOCK) {
    const end = Math.min(length, start + BLOCK);
    const pcm = new Int16Array(end - start);
    for (let i = start; i < end; i++) {
      const s = Math.max(-1, Math.min(1, mono[i]));
      pcm[i - start] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const out = encoder.encodeBuffer(pcm);
    if (out && out.length > 0) chunks.push(new Uint8Array(out));
    onProgress(end / length);
    // 让界面有机会刷新进度
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const tail = encoder.flush();
  if (tail && tail.length > 0) chunks.push(new Uint8Array(tail));

  const mp3 = new Blob(chunks, { type: 'audio/mpeg' });
  if (!mp3.size) throw new Error('转换结果为空');
  onProgress(1);
  return { blob: mp3, duration: length / sampleRate };
}
