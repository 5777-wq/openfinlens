#!/usr/bin/env node
/* _scripts/build-brand-icons.mjs —— 零依赖品牌圆角方（Squircle）图标管线
 *
 * 使用官方不可篡改的「量化盘口斜切四柱」几何（与 apps/terminal/assets/logo-light.svg 同源），
 * 用连续超椭圆（Apple / macOS Big Sur Squircle, n=4.6）+ 4×4 超采样抗锯齿生成全端图标：
 *   · 透明圆角方：桌面 icon.png / icon-256.png / icon-32.png、7 帧多分辨率 icon.ico、
 *     PWA icon-192/512.png、Android res/mipmap-*\ic_launcher.png
 *   · 满幅无透明角：iOS apple-touch-icon.png (180×180)、PWA icon-maskable-512.png (512×512)
 *
 * 绝不修改 apps/terminal/assets/logo*.svg/png 或 index.html .logo-mark。
 * 零第三方依赖：仅使用 node:fs / node:path / node:zlib / node:url。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '..');

/* ---------- 官方「量化盘口斜切四柱」几何（不可篡改） ---------- */
const BARS = [
  { pts: [[6, 44], [14.8, 44], [18.825, 32.5], [10.025, 32.5]], rgb: [0x73, 0x73, 0x73] },
  { pts: [[16.8, 48], [25.6, 48], [33.65, 25], [24.85, 25]], rgb: [0x14, 0x14, 0x14] },
  { pts: [[29, 48], [37.8, 48], [49, 16], [40.2, 16]], rgb: [0x14, 0x14, 0x14] },
  { pts: [[44.35, 39], [53.15, 39], [58.05, 25], [49.25, 25]], rgb: [0x15, 0x63, 0xc0] },
];
const LOGO_CX = 32.025;
const LOGO_CY = 32.0;
const LOGO_W = 52.05; // 58.05 - 6.0

/* ---------- 纯 Node PNG 编码器（RGBA8 + CRC32） ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8);  // bit depth
  ihdr.writeUInt8(6, 9);  // color type: RGBA
  ihdr.writeUInt8(0, 10); // compression
  ihdr.writeUInt8(0, 11); // filter
  ihdr.writeUInt8(0, 12); // interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 几何与合成工具 ---------- */
function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function lerp(a, b, t) { return a + (b - a) * t; }

function squircleDist(x, y, cx, cy, R, n = 4.6) {
  const u = Math.abs(x - cx) / R;
  const v = Math.abs(y - cy) / R;
  if (u === 0 && v === 0) return 0;
  return Math.pow(Math.pow(u, n) + Math.pow(v, n), 1 / n);
}

/* 近似到超椭圆边界的像素距离（负值在内部，正值在外部） */
function squirclePixelSdf(x, y, cx, cy, R, n = 4.6) {
  const d = squircleDist(x, y, cx, cy, R, n);
  if (d < 1e-6) return -R;
  const u = Math.abs(x - cx) / R;
  const v = Math.abs(y - cy) / R;
  const p = Math.pow(d, 1 - n);
  const gx = p * Math.pow(u, n - 1) / R;
  const gy = p * Math.pow(v, n - 1) / R;
  const gnorm = Math.hypot(gx, gy) || (1 / R);
  return (d - 1) / gnorm;
}

/* 凸多边形点包含测试（顺/逆时针均可） */
function pointInQuad(px, py, pts) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) & 3];
    const cross = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
    if (Math.abs(cross) < 1e-9) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/* 预乘 Alpha 叠加：src 盖在 dst 上 */
function over(dst, sr, sg, sb, sa) {
  if (sa <= 0) return;
  const da = dst[3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  dst[0] = (sr * sa + dst[0] * da * (1 - sa)) / outA;
  dst[1] = (sg * sa + dst[1] * da * (1 - sa)) / outA;
  dst[2] = (sb * sa + dst[2] * da * (1 - sa)) / outA;
  dst[3] = outA;
}

function porcelainGradient(t, mode) {
  if (mode === 'maskable') {
    return [lerp(250, 239, t), lerp(250, 239, t), lerp(248, 237, t)];
  }
  if (mode === 'apple') {
    return [lerp(255, 241, t), lerp(255, 241, t), lerp(255, 238, t)];
  }
  // squircle: #FFFFFF → #FAFAF8 → #EFEFED
  if (t <= 0.5) {
    const k = t * 2;
    return [lerp(255, 250, k), lerp(255, 250, k), lerp(255, 248, k)];
  }
  const k = (t - 0.5) * 2;
  return [lerp(250, 239, k), lerp(250, 239, k), lerp(248, 237, k)];
}

/**
 * 渲染指定尺寸图标，返回 RGBA Buffer (size * size * 4)
 * mode: 'squircle'（透明圆角方）| 'apple'（满幅 180）| 'maskable'（满幅 PWA）
 */
function renderIcon(size, mode = 'squircle') {
  const buf = Buffer.alloc(size * size * 4);
  const isTiny = size <= 32;
  const ss = size <= 64 ? 4 : 3; // 小图 4×4，中大图 3×3（超平滑抗锯齿且构建快）
  const invSs = 1 / (ss * ss);

  const cx = size / 2;
  const R = isTiny ? size * 0.455 : size * 0.425;
  const cy = mode === 'squircle' ? (size / 2 - (isTiny ? size * 0.008 : size * 0.012)) : size / 2;

  // 官方四柱等比缩放与居中
  const logoTargetW = mode === 'maskable'
    ? size * 0.58
    : mode === 'apple'
      ? size * 0.66
      : R * 2 * (isTiny ? 0.78 : 0.72);
  const scale = logoTargetW / LOGO_W;
  const scaledBars = BARS.map((bar) => ({
    rgb: bar.rgb,
    pts: bar.pts.map(([bx, by]) => [cx + (bx - LOGO_CX) * scale, cy + (by - LOGO_CY) * scale]),
  }));

  // 描边与投影参数
  const rimWidth = size <= 32 ? 0.95 : (size <= 64 ? 1.0 : 1.5);
  const shadowDy = isTiny ? size * 0.016 : size * 0.024;
  const shadowSpread = isTiny ? Math.max(0.8, size * 0.026) : size * 0.036;
  const maxMargin = Math.max(0.5, cx - R - 0.5);
  const specWidth = size <= 32 ? 0.9 : (size <= 128 ? 1.25 : 1.6);

  const acc = [0, 0, 0, 0];
  const sample = [0, 0, 0, 0];

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      // 透明圆角方：四角严格归零
      if (mode === 'squircle' && (px === 0 || py === 0 || px === size - 1 || py === size - 1)) {
        const edgeSdf = squirclePixelSdf(px + 0.5, py + 0.5, cx, cy, R);
        if (edgeSdf > 0.6) continue;
      }

      acc[0] = 0; acc[1] = 0; acc[2] = 0; acc[3] = 0;

      for (let sy = 0; sy < ss; sy++) {
        const y = py + (sy + 0.5) / ss;
        for (let sx = 0; sx < ss; sx++) {
          const x = px + (sx + 0.5) / ss;
          sample[0] = 0; sample[1] = 0; sample[2] = 0; sample[3] = 0;

          if (mode === 'squircle') {
            // 1. 柔和环境投影（严格收敛在透明边距内，绝不裁边）
            const shSdf = squirclePixelSdf(x, y - shadowDy, cx, cy, R);
            if (shSdf > -1.0 && shSdf < shadowSpread) {
              const edgeFade = clamp01((maxMargin - Math.max(Math.abs(x - cx), Math.abs(y - cy)) + 0.5) / Math.max(1.2, shadowSpread * 0.7));
              const d = Math.max(0, shSdf + 0.5);
              const t = d / shadowSpread;
              const shA = 0.16 * (1 - t) * (1 - t) * (edgeFade * edgeFade);
              // 四角外侧严防残留微 alpha
              const boxDist = Math.min(x, y, size - x, size - y);
              const guard = clamp01((boxDist - 0.8) / Math.max(1.0, shadowSpread * 0.5));
              over(sample, 0, 0, 0, shA * guard);
            }

            // 2. 超椭圆主体（Studio Porcelain 垂直微渐变）
            const sdf = squirclePixelSdf(x, y, cx, cy, R);
            if (sdf < 0.75) {
              const cov = clamp01(0.5 - sdf / 1.0);
              const gradT = clamp01((y - (cy - R)) / (2 * R));
              const [gr, gg, gb] = porcelainGradient(gradT, 'squircle');
              over(sample, gr, gg, gb, cov);

              // 3. 顶部内高光（仅上半部 45% 淡出）
              if (sdf < 0 && sdf > -specWidth - 0.8 && y < cy - R * 0.1) {
                const topFade = clamp01(((cy - R * 0.1) - y) / (R * 0.9));
                const band = clamp01(1 - Math.abs(sdf + specWidth * 0.65) / (specWidth * 0.65));
                over(sample, 255, 255, 255, cov * 0.85 * band * topFade);
              }

              // 4. 官方 4 根斜切柱
              for (let i = 0; i < 4; i++) {
                const b = scaledBars[i];
                if (pointInQuad(x, y, b.pts)) {
                  over(sample, b.rgb[0], b.rgb[1], b.rgb[2], cov);
                  break;
                }
              }

              // 5. 极细外描边（白/深双壁纸下都利落）
              const rimInner = -rimWidth;
              if (sdf >= rimInner - 0.4 && sdf <= 0.35) {
                const rimCov = clamp01((sdf - rimInner) / 0.45) * cov;
                over(sample, 20, 20, 20, 0.13 * rimCov);
              }
            }
          } else {
            // 满幅变体（apple-touch-icon / maskable）
            const gradT = clamp01(y / size);
            const [gr, gg, gb] = porcelainGradient(gradT, mode);
            sample[0] = gr; sample[1] = gg; sample[2] = gb; sample[3] = 1;
            for (let i = 0; i < 4; i++) {
              const b = scaledBars[i];
              if (pointInQuad(x, y, b.pts)) {
                sample[0] = b.rgb[0]; sample[1] = b.rgb[1]; sample[2] = b.rgb[2]; sample[3] = 1;
                break;
              }
            }
          }

          // 预乘累加
          const a = sample[3];
          acc[0] += sample[0] * a;
          acc[1] += sample[1] * a;
          acc[2] += sample[2] * a;
          acc[3] += a;
        }
      }

      const outA = acc[3] * invSs;
      const idx = (py * size + px) * 4;
      if (outA <= 0.001) {
        buf[idx] = 0; buf[idx + 1] = 0; buf[idx + 2] = 0; buf[idx + 3] = 0;
      } else {
        const r = Math.round(Math.min(255, Math.max(0, acc[0] / acc[3])));
        const g = Math.round(Math.min(255, Math.max(0, acc[1] / acc[3])));
        const b = Math.round(Math.min(255, Math.max(0, acc[2] / acc[3])));
        const aByte = mode === 'squircle' ? Math.round(Math.min(255, Math.max(0, outA * 255))) : 255;
        buf[idx] = r; buf[idx + 1] = g; buf[idx + 2] = b; buf[idx + 3] = aByte;
      }
    }
  }

  // 严格保证圆角方四个绝对角落像素完全透明（零杂边）
  if (mode === 'squircle') {
    const corners = [0, size - 1, (size - 1) * size, size * size - 1];
    for (const c of corners) buf[c * 4 + 3] = 0;
  }
  return buf;
}

/* ---------- Windows 多分辨率 ICO 编码器（16..128 DIB + 256 PNG） ---------- */
function rgbaToBmpDib(size, rgba) {
  const headerSize = 40;
  const xorRow = size * 4;
  const xorSize = xorRow * size;
  const andRow = Math.ceil(size / 32) * 4; // 1-bit mask padded to 4-byte boundary
  const andSize = andRow * size;
  const out = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  out.writeUInt32LE(headerSize, 0);
  out.writeInt32LE(size, 4);
  out.writeInt32LE(size * 2, 8); // biHeight = XOR + AND
  out.writeUInt16LE(1, 12);      // biPlanes
  out.writeUInt16LE(32, 14);     // biBitCount
  out.writeUInt32LE(0, 16);      // BI_RGB
  out.writeUInt32LE(xorSize + andSize, 20);

  // Bottom-up BGRA XOR bitmap
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    const dstRow = headerSize + y * xorRow;
    const srcRow = srcY * size * 4;
    for (let x = 0; x < size; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 4;
      const a = rgba[si + 3];
      out[di] = a ? rgba[si + 2] : 0;     // B
      out[di + 1] = a ? rgba[si + 1] : 0; // G
      out[di + 2] = a ? rgba[si] : 0;     // R
      out[di + 3] = a;                    // A
    }
  }

  // Bottom-up 1-bit AND mask（alpha === 0 的像素标 1 = 透明，确保老旧外壳也正常抠图）
  const andBase = headerSize + xorSize;
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    const rowOff = andBase + y * andRow;
    for (let x = 0; x < size; x++) {
      const a = rgba[(srcY * size + x) * 4 + 3];
      if (a === 0) out[rowOff + (x >> 3)] |= (0x80 >> (x & 7));
    }
  }
  return out;
}

function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  const payloads = [];
  let offset = 6 + frames.length * 16;

  for (const f of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(f.size >= 256 ? 0 : f.size, 0);
    entry.writeUInt8(f.size >= 256 ? 0 : f.size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(f.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    payloads.push(f.data);
    offset += f.data.length;
  }
  return Buffer.concat([header, ...entries, ...payloads]);
}

function writeOut(rel, buf) {
  const fp = path.join(REPO, rel);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, buf);
  console.log(`  ✓ ${rel} (${buf.length}B)`);
}

export function buildAllBrandIcons() {
  console.log('Generating studio rounded squircle brand icons...');

  const cache = new Map();
  const getRgba = (size, mode = 'squircle') => {
    const key = `${mode}:${size}`;
    if (!cache.has(key)) cache.set(key, renderIcon(size, mode));
    return cache.get(key);
  };

  // PWA & Terminal Icons
  const png512 = encodePng(512, getRgba(512, 'squircle'));
  const png192 = encodePng(192, getRgba(192, 'squircle'));
  const pngApple = encodePng(180, getRgba(180, 'apple'));
  const pngMask512 = encodePng(512, getRgba(512, 'maskable'));

  writeOut('apps/terminal/assets/icons/icon-512.png', png512);
  writeOut('apps/terminal/assets/icons/icon-192.png', png192);
  writeOut('apps/terminal/assets/icons/apple-touch-icon.png', pngApple);
  writeOut('apps/terminal/assets/icons/icon-maskable-512.png', pngMask512);

  // Android Mipmap Launchers (rounded squircle)
  for (const [dir, sz] of [
    ['mdpi', 48],
    ['hdpi', 72],
    ['xhdpi', 96],
    ['xxhdpi', 144],
    ['xxxhdpi', 192],
  ]) {
    const data = sz === 192 ? png192 : encodePng(sz, getRgba(sz, 'squircle'));
    writeOut(`android/res/mipmap-${dir}/ic_launcher.png`, data);
  }

  // Desktop PNGs
  const png256 = encodePng(256, getRgba(256, 'squircle'));
  const png32 = encodePng(32, getRgba(32, 'squircle'));
  writeOut('desktop/icons/icon.png', png512);
  writeOut('desktop/icons/icon-256.png', png256);
  writeOut('desktop/icons/icon-32.png', png32);

  // Desktop Multi-Resolution ICO (16/24/32/48/64/128 DIB + 256 PNG)
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoFrames = icoSizes.map((sz) => ({
    size: sz,
    data: sz === 256 ? png256 : rgbaToBmpDib(sz, getRgba(sz, 'squircle')),
  }));
  const ico = buildIco(icoFrames);
  writeOut('desktop/icons/icon.ico', ico);
  console.log(`Done: 13 assets + 7-frame ICO (${icoSizes.join('/')}px).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAllBrandIcons();
}
