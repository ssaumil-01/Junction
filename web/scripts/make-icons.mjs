// Draws the app icon (two tracks joining into one) as PNGs with no dependencies.
// Run: npm run icons -w web
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [0x14, 0x40, 0x7a];
const FG = [0xff, 0xff, 0xff];
const SEGS = [
  [0.32, 0.22, 0.5, 0.55],
  [0.68, 0.22, 0.5, 0.55],
  [0.5, 0.55, 0.5, 0.8],
];
const HALF_W = 0.05;

function distToSeg(px, py, [ax, ay, bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, scale) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const SS = 4; // 4x4 supersampling for smooth edges
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const u = 0.5 + ((x + (sx + 0.5) / SS) / size - 0.5) / scale;
          const v = 0.5 + ((y + (sy + 0.5) / SS) / size - 0.5) / scale;
          if (SEGS.some((s) => distToSeg(u, v, s) <= HALF_W)) hit++;
        }
      const a = hit / (SS * SS);
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] * (1 - a) + FG[c] * a);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(new URL('icon-192.png', out), png(192, 1));
writeFileSync(new URL('icon-512.png', out), png(512, 1));
writeFileSync(new URL('maskable-512.png', out), png(512, 0.72)); // inside the 80% safe zone

const path = SEGS.map(([ax, ay, bx, by]) => `M${ax * 64} ${ay * 64}L${bx * 64} ${by * 64}`).join('');
writeFileSync(
  new URL('../public/favicon.svg', import.meta.url),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#14407a"/><path d="${path}" stroke="#fff" stroke-width="${HALF_W * 128}" stroke-linecap="round" fill="none"/></svg>\n`,
);
console.log('icons written');
