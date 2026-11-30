// Cutest Cat Picture Showdown — entry program.
// Draws one cute kitten picture procedurally (SDF rasterizer + hand-rolled
// PNG encoder, Node stdlib only) and writes /output/entry.png.
// Deterministic: no randomness, no time, no network, no files read.
// Scene: a tiny ginger kitten peeking out of a cardboard box, a red yarn
// ball beside it, floating hearts — a small story in one warm frame.
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 640;
const H = 640;
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const OUT = `${OUT_DIR}/entry.png`;

type RGB = [number, number, number];

// ---------- tiny helpers ----------
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix3 = (c1: RGB, c2: RGB, t: number): RGB => [
  lerp(c1[0], c2[0], t),
  lerp(c1[1], c2[1], t),
  lerp(c1[2], c2[2], t),
];

// ---------- canvas ----------
const px = new Float32Array(W * H * 3);
const TOP: RGB = [252, 239, 216]; // warm cream
const BOTTOM: RGB = [243, 196, 143]; // soft peach
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  const base = mix3(TOP, BOTTOM, t);
  for (let x = 0; x < W; x++) {
    const dx = (x - 320) / 452;
    const dy = (y - 300) / 452;
    const r = Math.sqrt(dx * dx + dy * dy);
    const vig = 1 - 0.09 * smoothstep(0.55, 1.05, r);
    const i = (y * W + x) * 3;
    px[i] = base[0] * vig;
    px[i + 1] = base[1] * vig;
    px[i + 2] = base[2] * vig;
  }
}

// ---------- SDF primitives (distance to shape edge, negative inside) ----------
const sdCircle = (x: number, y: number, cx: number, cy: number, r: number) =>
  Math.hypot(x - cx, y - cy) - r;

function sdEllipse(
  x: number, y: number, cx: number, cy: number,
  rx: number, ry: number, rot: number,
) {
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  const dx = x - cx;
  const dy = y - cy;
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  const qx = lx / rx;
  const qy = ly / ry;
  return (Math.hypot(qx, qy) - 1) * Math.min(rx, ry);
}

function sdRoundBox(
  x: number, y: number, cx: number, cy: number,
  hw: number, hh: number, r: number, rot = 0,
) {
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  const dx = x - cx;
  const dy = y - cy;
  const lx = Math.abs(dx * c - dy * s) - (hw - r);
  const ly = Math.abs(dx * s + dy * c) - (hh - r);
  const ax = Math.max(lx, 0);
  const ay = Math.max(ly, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(lx, ly), 0) - r;
}

function sdCapsule(
  x: number, y: number, x1: number, y1: number, x2: number, y2: number, w: number,
) {
  const ex = x2 - x1;
  const ey = y2 - y1;
  const len2 = ex * ex + ey * ey;
  let t = len2 === 0 ? 0 : ((x - x1) * ex + (y - y1) * ey) / len2;
  t = clamp(t, 0, 1);
  const qx = x - (x1 + t * ex);
  const qy = y - (y1 + t * ey);
  return Math.hypot(qx, qy) - w / 2;
}

function sdArc(
  x: number, y: number, cx: number, cy: number,
  R: number, t: number, a0: number, a1: number,
) {
  const dx = x - cx;
  const dy = y - cy;
  const r = Math.hypot(dx, dy);
  let a = Math.atan2(dy, dx);
  if (a < a0) a = a0;
  if (a > a1) a = a1;
  const ex = cx + R * Math.cos(a);
  const ey = cy + R * Math.sin(a);
  if (Math.atan2(dy, dx) >= a0 && Math.atan2(dy, dx) <= a1) {
    return Math.abs(r - R) - t / 2;
  }
  return Math.hypot(x - ex, y - ey) - t / 2;
}

// ---------- painter ----------
interface Shape {
  d: (x: number, y: number) => number;
  color: RGB;
  alpha: number;
  edge: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const shapes: Shape[] = [];
function add(
  d: (x: number, y: number) => number, color: RGB, alpha: number,
  edge: number, minX: number, minY: number, maxX: number, maxY: number,
) {
  shapes.push({
    d, color, alpha, edge,
    minX: Math.max(0, Math.floor(minX)),
    minY: Math.max(0, Math.floor(minY)),
    maxX: Math.min(W - 1, Math.ceil(maxX)),
    maxY: Math.min(H - 1, Math.ceil(maxY)),
  });
}
const circle = (cx: number, cy: number, r: number, c: RGB, a = 1, e = 1.2) =>
  add((x, y) => sdCircle(x, y, cx, cy, r), c, a, e, cx - r - e, cy - r - e, cx + r + e, cy + r + e);
const ellipse = (
  cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB, a = 1, e = 1.2,
) =>
  add(
    (x, y) => sdEllipse(x, y, cx, cy, rx, ry, rot), c, a, e,
    cx - rx - ry - e, cy - rx - ry - e, cx + rx + ry + e, cy + rx + ry + e,
  );
const rrect = (
  cx: number, cy: number, hw: number, hh: number, r: number, c: RGB, a = 1, e = 1.2, rot = 0,
) =>
  add(
    (x, y) => sdRoundBox(x, y, cx, cy, hw, hh, r, rot), c, a, e,
    cx - hw - hh - e, cy - hw - hh - e, cx + hw + hh + e, cy + hw + hh + e,
  );
const capsule = (
  x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a = 1, e = 1.2,
) =>
  add(
    (x, y) => sdCapsule(x, y, x1, y1, x2, y2, w), c, a, e,
    Math.min(x1, x2) - w - e, Math.min(y1, y2) - w - e,
    Math.max(x1, x2) + w + e, Math.max(y1, y2) + w + e,
  );
const arc = (
  cx: number, cy: number, R: number, t: number, a0: number, a1: number, c: RGB, a = 1, e = 1.2,
) =>
  add(
    (x, y) => sdArc(x, y, cx, cy, R, t, a0, a1), c, a, e,
    cx - R - t - e, cy - R - t - e, cx + R + t + e, cy + R + t + e,
  );

function heart(cx: number, cy: number, s: number, c: RGB, a = 1) {
  circle(cx - s * 0.45, cy - s * 0.25, s * 0.55, c, a);
  circle(cx + s * 0.45, cy - s * 0.25, s * 0.55, c, a);
  rrect(cx, cy + s * 0.45, s * 0.78, s * 0.78, s * 0.25, c, a, 1.2, Math.PI / 4);
}

// ---------- palette ----------
const GINGER: RGB = [242, 166, 90];
const GINGER_DARK: RGB = [222, 144, 64];
const CREAM: RGB = [255, 243, 220];
const PINK: RGB = [242, 160, 160];
const PINK_SOFT: RGB = [232, 122, 122];
const KRAFT: RGB = [198, 138, 75];
const KRAFT_DARK: RGB = [169, 111, 53];
const BOX_DARK: RGB = [124, 79, 34];
const RED: RGB = [217, 79, 79];
const RED_DARK: RGB = [168, 50, 50];
const DARK: RGB = [51, 32, 15];
const WHITE: RGB = [255, 253, 248];

// ---------- scene, back to front ----------
// soft sun glow
circle(320, 250, 380, [255, 243, 214], 0.45, 150);
// floor band
rrect(320, 565, 320, 95, 0, [233, 174, 124], 1, 1.2);
// soft shadow under the box
ellipse(320, 602, 190, 20, 0, [185, 127, 69], 0.35, 12);
// tail curling up behind the box, right side (many overlapping discs
// along a quadratic curve so the silhouette stays smooth, not beaded)
{
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i <= 13; i++) {
    const t = i / 13;
    const x = (1 - t) * (1 - t) * 470 + 2 * (1 - t) * t * 575 + t * t * 560;
    const y = (1 - t) * (1 - t) * 590 + 2 * (1 - t) * t * 540 + t * t * 420;
    pts.push([x, y, 24 - 11 * t]);
  }
  for (const [x, y, r] of pts) circle(x, y, r, GINGER, 1, 1.2);
  circle(560, 420, 13, GINGER_DARK, 1, 1.2);
}
// yarn ball + loose strand
circle(118, 562, 48, RED, 1, 1.2);
arc(118, 562, 34, 5, -2.6, -0.6, RED_DARK, 0.85, 1.2);
arc(118, 562, 34, 5, 0.5, 2.4, RED_DARK, 0.85, 1.2);
ellipse(102, 546, 15, 9, -0.5, WHITE, 0.3, 6);
capsule(152, 542, 205, 505, 4, [192, 69, 69], 1, 1.2);
capsule(205, 505, 252, 455, 4, [192, 69, 69], 1, 1.2);
// cardboard box
rrect(320, 436, 135, 21, 10, BOX_DARK, 1, 1.2); // dark opening
rrect(320, 515, 170, 85, 14, KRAFT, 1, 1.2); // front face
rrect(178, 428, 46, 17, 8, KRAFT_DARK, 1, 1.2, -0.32); // left flap
rrect(462, 428, 46, 17, 8, KRAFT_DARK, 1, 1.2, 0.32); // right flap
capsule(320, 432, 320, 598, 10, KRAFT_DARK, 0.45, 1.2); // tape stripe
// kitten ears (behind head) — tall, narrow and tilted so they read as
// pointy cat ears, not round mouse ears
ellipse(232, 212, 33, 62, -0.62, GINGER, 1, 1.2);
ellipse(408, 212, 33, 62, 0.62, GINGER, 1, 1.2);
ellipse(238, 222, 18, 38, -0.62, PINK, 0.95, 1.2);
ellipse(402, 222, 18, 38, 0.62, PINK, 0.95, 1.2);
// kitten head
circle(320, 335, 112, GINGER, 1, 1.2);
// forehead stripes
capsule(292, 232, 288, 258, 7, GINGER_DARK, 0.7, 1.2);
capsule(320, 226, 320, 254, 7, GINGER_DARK, 0.7, 1.2);
capsule(348, 232, 352, 258, 7, GINGER_DARK, 0.7, 1.2);
// rim light on top of the head
arc(320, 335, 108, 6, -2.8, -0.4, [255, 217, 160], 0.5, 1.2);
// cream muzzle patch
ellipse(320, 368, 76, 60, 0, CREAM, 0.92, 1.2);
// eyes
circle(274, 318, 25, WHITE, 1, 1.2);
circle(366, 318, 25, WHITE, 1, 1.2);
circle(276, 320, 11.5, DARK, 1, 1.2);
circle(364, 320, 11.5, DARK, 1, 1.2);
circle(267, 310, 5, WHITE, 1, 1.2);
circle(357, 310, 5, WHITE, 1, 1.2);
circle(280, 326, 2.5, WHITE, 0.9, 1.2);
circle(370, 326, 2.5, WHITE, 0.9, 1.2);
// blush
ellipse(240, 368, 19, 11, 0, PINK, 0.4, 6);
ellipse(400, 368, 19, 11, 0, PINK, 0.4, 6);
// nose + mouth
ellipse(320, 370, 13, 8.5, 0, PINK_SOFT, 1, 1.2);
capsule(320, 380, 302, 394, 3, [122, 74, 34], 0.85, 1.2);
capsule(320, 380, 338, 394, 3, [122, 74, 34], 0.85, 1.2);
// whiskers
capsule(296, 356, 222, 340, 2, [255, 248, 236], 0.75, 1.2);
capsule(296, 368, 220, 368, 2, [255, 248, 236], 0.75, 1.2);
capsule(296, 380, 224, 396, 2, [255, 248, 236], 0.75, 1.2);
capsule(344, 356, 418, 340, 2, [255, 248, 236], 0.75, 1.2);
capsule(344, 368, 420, 368, 2, [255, 248, 236], 0.75, 1.2);
capsule(344, 380, 416, 396, 2, [255, 248, 236], 0.75, 1.2);
// paws resting on the box edge
ellipse(256, 448, 30, 19, 0, CREAM, 1, 1.2);
ellipse(384, 448, 30, 19, 0, CREAM, 1, 1.2);
// floating hearts
heart(528, 148, 15, PINK, 0.95);
heart(586, 214, 9, PINK, 0.9);
// sparkles
capsule(90, 150, 90, 178, 3, WHITE, 0.7, 1.2);
capsule(76, 164, 104, 164, 3, WHITE, 0.7, 1.2);
capsule(560, 330, 560, 350, 2.5, WHITE, 0.65, 1.2);
capsule(550, 340, 570, 340, 2.5, WHITE, 0.65, 1.2);
capsule(70, 300, 70, 316, 2.5, WHITE, 0.6, 1.2);
capsule(62, 308, 78, 308, 2.5, WHITE, 0.6, 1.2);

// ---------- render ----------
for (const s of shapes) {
  for (let y = s.minY; y <= s.maxY; y++) {
    for (let x = s.minX; x <= s.maxX; x++) {
      const d = s.d(x + 0.5, y + 0.5);
      if (d > s.edge) continue;
      const cov = clamp(0.5 - d / (2 * s.edge), 0, 1) * s.alpha;
      if (cov <= 0) continue;
      const i = (y * W + x) * 3;
      px[i] = lerp(px[i], s.color[0], cov);
      px[i + 1] = lerp(px[i + 1], s.color[1], cov);
      px[i + 2] = lerp(px[i + 2], s.color[2], cov);
    }
  }
}

// ---------- PNG encode (8-bit RGB, filter 0) ----------
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3);
  raw[row] = 0; // filter: None
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    raw[row + 1 + x * 3] = clamp(Math.round(px[i]), 0, 255);
    raw[row + 1 + x * 3 + 1] = clamp(Math.round(px[i + 1]), 0, 255);
    raw[row + 1 + x * 3 + 2] = clamp(Math.round(px[i + 2]), 0, 255);
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // color type RGB
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT, png);
console.log(`wrote ${OUT} (${png.length} bytes, ${W}x${H})`);
