// desktop/build-icons.mjs —— 零依赖图标打包：直接复用官方不可篡改资产生成 icon.png / icon.ico
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(DIR, 'icons');
const SRC_512 = path.resolve(DIR, '..', 'apps', 'terminal', 'assets', 'icons', 'icon-512.png');
const SRC_192 = path.resolve(DIR, '..', 'apps', 'terminal', 'assets', 'icons', 'icon-192.png');

fs.mkdirSync(OUT_DIR, { recursive: true });
const png512 = fs.readFileSync(SRC_512);
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), png512);

// Windows PNG-embedded .ico（使用官方 icon-192.png 帧：<=256px 标准兼容性最佳）
const png192 = fs.readFileSync(SRC_192);
function readPngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('Not a valid PNG file');
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
const { width, height } = readPngSize(png192);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // icon type
header.writeUInt16LE(1, 4); // image count

const entry = Buffer.alloc(16);
entry.writeUInt8(width >= 256 ? 0 : width, 0);
entry.writeUInt8(height >= 256 ? 0 : height, 1);
entry.writeUInt8(0, 2); // color palette
entry.writeUInt8(0, 3); // reserved
entry.writeUInt16LE(1, 4); // color planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(png192.length, 8);
entry.writeUInt32LE(6 + 16, 12); // image offset

const ico = Buffer.concat([header, entry, png192]);
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), ico);
console.log('icons generated:', path.join(OUT_DIR, 'icon.png'), `(${png512.length}B),`, path.join(OUT_DIR, 'icon.ico'), `(${ico.length}B, ${width}x${height})`);
