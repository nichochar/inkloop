// Draws the three toolbar/plugin icons as 48x48 black-on-transparent PNGs, so
// they can be regenerated without an image editor. Run: node scripts/make-icons.mjs
import {writeFileSync} from 'node:fs';
import {deflateSync} from 'node:zlib';

const N = 48;

function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Alpha for a set of thick polylines, 4x4 supersampled. */
function render(lines, width) {
  const alpha = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = x + (sx + 0.5) / 4;
          const py = y + (sy + 0.5) / 4;
          if (lines.some(l => l.slice(1).some((p, i) => segDist(px, py, l[i], p) <= width / 2))) {
            hits++;
          }
        }
      }
      alpha[y * N + x] = Math.round((hits / 16) * 255);
    }
  }
  return alpha;
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(alpha) {
  const raw = Buffer.alloc(N * (1 + N * 4));
  for (let y = 0; y < N; y++) {
    raw[y * (1 + N * 4)] = 0;
    for (let x = 0; x < N; x++) {
      const o = y * (1 + N * 4) + 1 + x * 4;
      raw[o + 3] = alpha[y * N + x]; // RGB stay 0: black ink
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(N, 0);
  ihdr.writeUInt32BE(N, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const box = [[6, 6], [42, 6], [42, 42], [6, 42], [6, 6]];
// Done: a check mark in a box, like the Done box printed on every page.
writeFileSync('assets/done.png', png(render([box, [[13, 25], [21, 33], [36, 15]]], 4)));
// Fetch: an arrow down onto a tray.
writeFileSync('assets/fetch.png', png(render([[[24, 5], [24, 31]], [[14, 21], [24, 31], [34, 21]], [[7, 32], [7, 42], [41, 42], [41, 32]]], 4)));
// Plugin icon: a loop of ink with a nib stroke.
writeFileSync('assets/icon.png', png(render([[[10, 34], [10, 14], [24, 6], [38, 14], [38, 34], [24, 42], [10, 34]], [[18, 24], [30, 24]]], 4)));
console.log('wrote assets/done.png, assets/fetch.png, assets/icon.png');
