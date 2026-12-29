// 生成应用图标 PNG（192 / 512 / maskable 512），无任何第三方依赖。
// 用法：node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');

/* ---------- 几何工具（设计坐标 0..512） ---------- */

function rrSDF(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2;
  const hy = (y1 - y0) / 2;
  const qx = Math.abs(px - cx) - (hx - r);
  const qy = Math.abs(py - cy) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function inRR(px, py, x0, y0, x1, y1, r) {
  return rrSDF(px, py, x0, y0, x1, y1, r) <= 0;
}

function inRing(px, py, x0, y0, x1, y1, r, t) {
  return rrSDF(px, py, x0, y0, x1, y1, r) <= 0 && rrSDF(px, py, x0 + t, y0 + t, x1 - t, y1 - t, Math.max(0, r - t)) > 0;
}

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function inCap(px, py, x1, y1, x2, y2, width) {
  return segDist(px, py, x1, y1, x2, y2) <= width / 2;
}

/** 绕 (cx,cy) 逆旋转 deg 度，让图形呈现为旋转了 deg 度 */
function unrotate(x, y, cx, cy, deg) {
  const a = (-deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/* ---------- 图形清单 ---------- */

function buildShapes(maskable) {
  const shapes = [];
  const bgHit = maskable
    ? () => true
    : (x, y) => inRR(x, y, 0, 0, 512, 512, 96);

  // 布面封皮（竖向渐变）
  shapes.push({
    hit: bgHit,
    color: (x, y) => {
      const t = clamp(y / 512, 0, 1);
      return [...mix([44, 78, 168], [22, 41, 92], t), 1];
    },
  });

  // 布纹：横向暗纹 + 纵向亮纹
  shapes.push({
    hit: (x, y) => bgHit(x, y) && (((Math.floor(y) % 6) + 6) % 6) < 2,
    color: () => [0, 0, 0, 0.1],
  });
  shapes.push({
    hit: (x, y) => bgHit(x, y) && (((Math.floor(x) % 6) + 6) % 6) < 2,
    color: () => [255, 255, 255, 0.05],
  });

  // 内页纸张 + 书脊压痕
  shapes.push({ hit: (x, y) => inRR(x, y, 112, 96, 400, 436, 20), color: () => [248, 245, 236, 1] });
  shapes.push({ hit: (x, y) => inRR(x, y, 112, 96, 146, 436, 14), color: () => [217, 211, 194, 1] });

  // 格线
  const line = [35, 64, 154, 0.42];
  for (const [x1, x2, yy] of [[182, 348, 190], [182, 348, 250], [182, 348, 310], [182, 286, 370]]) {
    shapes.push({ hit: (x, y) => inCap(x, y, x1, yy, x2, yy, 10), color: () => line });
  }

  // 朱红印章（绕 352,388 旋转 -6°）
  const seal = (x, y) => unrotate(x, y, 352, 388, -6);
  const cream = [251, 234, 223];
  shapes.push({
    hit: (x, y) => { const [rx, ry] = seal(x, y); return inRR(rx, ry, 292, 328, 412, 448, 18); },
    color: () => [192, 61, 43, 1],
  });
  shapes.push({
    hit: (x, y) => { const [rx, ry] = seal(x, y); return inRing(rx, ry, 304, 340, 400, 436, 10, 6); },
    color: () => [...cream, 0.7],
  });
  for (const [x1, y1, x2, y2] of [[328, 372, 376, 372], [348, 372, 348, 424], [348, 396, 376, 396], [340, 404, 370, 424]]) {
    shapes.push({
      hit: (x, y) => { const [rx, ry] = seal(x, y); return inCap(rx, ry, x1, y1, x2, y2, 10); },
      color: () => [...cream, 1],
    });
  }

  return shapes;
}

/* ---------- 渲染 ---------- */

function render(size, maskable) {
  const shapes = buildShapes(maskable);
  const SS = 3; // 每个像素 3x3 超采样
  const rgba = new Uint8Array(size * size * 4);
  const scale = maskable ? 0.8 : 1;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = px + (sx + 0.5) / SS;
          const uy = py + (sy + 0.5) / SS;
          // 像素坐标 → 设计坐标
          let x = (ux / size) * 512;
          let y = (uy / size) * 512;
          if (maskable) {
            x = 256 + (x - 256) / scale;
            y = 256 + (y - 256) / scale;
          }
          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;
          for (const shape of shapes) {
            if (!shape.hit(x, y)) continue;
            const [sr, sg, sb, sa] = shape.color(x, y);
            r = sr * sa + r * (1 - sa);
            g = sg * sa + g * (1 - sa);
            b = sb * sa + b * (1 - sa);
            a = sa + a * (1 - sa);
          }
          // 预乘叠加
          pr += r;
          pg += g;
          pb += b;
          pa += a;
        }
      }
      const n = SS * SS;
      const idx = (py * size + px) * 4;
      const alpha = pa / n;
      if (alpha > 0.0001) {
        rgba[idx] = Math.round(pr / n / alpha);
        rgba[idx + 1] = Math.round(pg / n / alpha);
        rgba[idx + 2] = Math.round(pb / n / alpha);
        rgba[idx + 3] = Math.round(alpha * 255);
      }
    }
  }
  return rgba;
}

/* ---------- PNG 编码 ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // 过滤类型 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 输出 ---------- */

mkdirSync(OUT_DIR, { recursive: true });
const targets = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
];
for (const t of targets) {
  const png = encodePNG(t.size, t.size, render(t.size, t.maskable));
  writeFileSync(join(OUT_DIR, t.file), png);
  console.log(`${t.file}  ${png.length} bytes`);
}
