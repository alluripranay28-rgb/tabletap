/**
 * Generates the PWA icons (module 64).
 *
 * Written out rather than drawn in a design tool and committed as opaque
 * binaries, so that a colour change is a one-line edit and anybody can see
 * what these files actually contain. This machine had no rsvg, no ImageMagick
 * and no PIL, so the PNGs are encoded here from first principles: zlib is in
 * Node, and a PNG is a signature plus three chunks.
 *
 * The mark is a rounded square with a T on it. At 48 physical pixels in a
 * task switcher, anything more detailed is mud.
 *
 *   node scripts/make-icons.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'web', 'public');

// --- PNG encoding ----------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

/** rgba: a Uint8ClampedArray of w*h*4. */
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type: RGBA
  // 10,11,12 are compression, filter and interlace: all zero, all default.

  // Filter byte 0 (None) on every scanline. These images are flat colour and
  // a few edges; paeth filtering would save little and cost clarity here.
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4)
      .copy(raw, y * (1 + w * 4) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- drawing ---------------------------------------------------------

const hex = (s) => [
  parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16),
];

/**
 * Draws at SS× and averages down, which is how the rounded corners and the
 * stem of the T come out smooth without a rasteriser.
 */
const SS = 4;

function draw(size, { bg, fg, pad = 0, glyphOnly = false }) {
  const S = size * SS;
  const big = new Uint8ClampedArray(S * S * 4);
  const [br, bgg, bb] = bg ? hex(bg) : [0, 0, 0];
  const [fr, fg2, fb] = hex(fg);

  const inset = pad * SS;
  const box = { x0: inset, y0: inset, x1: S - inset, y1: S - inset };
  const r = (box.x1 - box.x0) * 0.22;   // corner radius

  const inRounded = (x, y) => {
    if (x < box.x0 || x >= box.x1 || y < box.y0 || y >= box.y1) return false;
    const cx = Math.min(Math.max(x, box.x0 + r), box.x1 - r);
    const cy = Math.min(Math.max(y, box.y0 + r), box.y1 - r);
    const dx = x - cx, dy = y - cy;
    return dx * dx + dy * dy <= r * r;
  };

  // The T: a bar across the top and a stem down the middle, sized off the
  // box rather than the canvas so the maskable icon's padding shrinks it too.
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const barY0 = box.y0 + bh * 0.26, barY1 = barY0 + bh * 0.13;
  const barX0 = box.x0 + bw * 0.22, barX1 = box.x1 - bw * 0.22;
  const stemW = bw * 0.13;
  const stemX0 = box.x0 + bw / 2 - stemW / 2, stemX1 = stemX0 + stemW;
  const stemY1 = box.y1 - bh * 0.24;
  const inT = (x, y) =>
    (x >= barX0 && x < barX1 && y >= barY0 && y < barY1) ||
    (x >= stemX0 && x < stemX1 && y >= barY0 && y < stemY1);

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      if (glyphOnly) {
        // A notification badge is masked to a single colour by the platform,
        // so only its alpha carries any information.
        if (inT(x, y)) { big[i] = fr; big[i + 1] = fg2; big[i + 2] = fb; big[i + 3] = 255; }
        continue;
      }
      if (!inRounded(x, y)) continue;
      if (inT(x, y)) { big[i] = fr; big[i + 1] = fg2; big[i + 2] = fb; big[i + 3] = 255; }
      else { big[i] = br; big[i + 1] = bgg; big[i + 2] = bb; big[i + 3] = 255; }
    }
  }

  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r0 = 0, g0 = 0, b0 = 0, a0 = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * S + (x * SS + dx)) * 4;
          const a = big[i + 3];
          r0 += big[i] * a; g0 += big[i + 1] * a; b0 += big[i + 2] * a; a0 += a;
        }
      }
      const o = (y * size + x) * 4;
      if (a0 > 0) { out[o] = r0 / a0; out[o + 1] = g0 / a0; out[o + 2] = b0 / a0; }
      out[o + 3] = a0 / (SS * SS);
    }
  }
  return out;
}

// --- the files -------------------------------------------------------

// The app's own slate, matching the root layout's themeColor.
const BG = '#0f172a';
const FG = '#ffffff';

mkdirSync(OUT, { recursive: true });

const files = [
  // Referenced by sw.js since module 62, and missing until now: every push
  // notification has been falling back to the browser's own glyph.
  ['icon-192.png', 192, { bg: BG, fg: FG }],
  ['icon-512.png', 512, { bg: BG, fg: FG }],
  // Maskable: Android crops to a circle of about 80%, so the mark is inset
  // far enough that nothing of it is ever cut off.
  ['icon-maskable-512.png', 512, { bg: BG, fg: FG, pad: 54 }],
  ['apple-touch-icon.png', 180, { bg: BG, fg: FG }],
  ['badge-72.png', 72, { fg: FG, glyphOnly: true }],
];

for (const [name, size, opts] of files) {
  const buf = png(size, size, draw(size, opts));
  writeFileSync(join(OUT, name), buf);
  console.log(`${name.padEnd(24)} ${size}×${size}  ${buf.length} bytes`);
}
