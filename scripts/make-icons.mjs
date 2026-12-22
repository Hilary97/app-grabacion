// Generates the PWA icons as PNG with zero dependencies (zlib only).
// Draws a dark rounded square with three level-meter bars.

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'icons');

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, pixels) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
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

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = a;
  };

  // background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      set(x, y, 0x0b, 0x0f, 0x14);
    }
  }

  // three meter bars
  const barW = Math.floor(size * 0.16);
  const gap = Math.floor(size * 0.08);
  const total = barW * 3 + gap * 2;
  const startX = Math.floor((size - total) / 2);
  const baseY = Math.floor(size * 0.82);
  const heights = [Math.floor(size * 0.32), Math.floor(size * 0.52), Math.floor(size * 0.42)];
  const colors = [
    [0x35, 0xd0, 0x7f],
    [0xff, 0xb0, 0x20],
    [0xff, 0x4d, 0x4d],
  ];

  for (let b = 0; b < 3; b++) {
    const x0 = startX + b * (barW + gap);
    const h = heights[b];
    const y0 = baseY - h;
    for (let y = y0; y < baseY; y++) {
      for (let x = x0; x < x0 + barW; x++) {
        const [r, g, bl] = colors[b];
        set(x, y, r, g, bl);
      }
    }
  }

  return encodePng(size, size, pixels);
}

mkdirSync(outDir, { recursive: true });
for (const size of [180, 512]) {
  writeFileSync(join(outDir, `icon-${size}.png`), drawIcon(size));
  console.log(`icons/icon-${size}.png`);
}
