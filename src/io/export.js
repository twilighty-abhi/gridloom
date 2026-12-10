// Export module: PNG (or a ZIP of numbered PNGs), sprite sheets (+ Aseprite-style JSON),
// animated GIF (own GIF89a encoder: median-cut quantiser + LZW), SVG (cell-style aware)
// and code snippets (CSS box-shadow, C arrays for microcontrollers, JSON, text art).
//
// Pure helpers are exported for tests and reuse:
//   encodeGif(frames, w, h, opts) -> Uint8Array      makeZip(files) -> Uint8Array      crc32(u8)
//   buildSvg(pixels, w, h, opts) -> string           buildCode(frames, w, h, opts) -> { text, ext }
//   layoutSpriteSheet(n, fw, fh, opts)               buildSpriteSheet(frames, w, h, opts) -> { canvas, json, ... }
//   medianCut(entries, max)  gatherFrames(opts)  resolveScale(...)  sanitizeFilename(name)  gridLineMap(...)
import {
  state, bus, h, svgIcon, openDialog, toast, segmented,
  registerCommand, addMenuItem, compositeFrame, pixelsToCanvas,
  saveFile, canvasToBlob, copyText, copyImage,
  rgba, unpack, packedToHex, packedToCss, hexToPacked, blendPixel,
} from '../core/index.js';

// ------------------------------------------------------------------------------------------
// constants & settings
// ------------------------------------------------------------------------------------------
const LS_KEY = 'gridloom:export';
const AUTO_TARGET = 512;            // "auto" scale: longest side >= 512 px
const MAX_SIDE = 16384;             // browser canvas limits (per side / area)
const MAX_AREA = 64 * 1024 * 1024;
const MAX_GIF_SIDE = 4096;
const GRID_MIN_SCALE = 4;           // raster grid lines need room inside each cell
const CODE_PREVIEW_LIMIT = 300000;  // chars shown in the code textarea

const TABS = [
  { value: 'png', label: 'PNG' }, { value: 'sheet', label: 'Sprite sheet' }, { value: 'gif', label: 'GIF' },
  { value: 'svg', label: 'SVG' }, { value: 'code', label: 'Code' },
];
const TAB_IDS = TABS.map((t) => t.value);
const SVG_SHAPES = [
  { value: 'view', label: 'Match canvas' }, { value: 'square', label: 'Squares' }, { value: 'rounded', label: 'Rounded squares' },
  { value: 'round', label: 'Dots' }, { value: 'bead', label: 'Beads (with hole)' }, { value: 'stitch', label: 'Cross-stitch cells' },
];
const SHAPE_NAMES = { square: 'Squares', rounded: 'Rounded', round: 'Dots', bead: 'Beads', stitch: 'Cross-stitch' };
const CODE_FORMATS = [
  { value: 'css', label: 'CSS box-shadow' },
  { value: 'c565', label: 'C array · RGB565 (uint16_t)' },
  { value: 'c888', label: 'C array · RGB888 (uint32_t)' },
  { value: 'c1bit', label: 'C array · 1-bit packed (OLED / LED)' },
  { value: 'json', label: 'JSON · rows of hex colors' },
  { value: 'text', label: 'Text art + legend' },
];
const CODE_IDS = CODE_FORMATS.map((c) => c.value);

const DEFAULTS = Object.freeze({
  tab: 'png', scale: 'auto', fitPx: 512,
  frames: { png: 'current', gif: 'all', code: 'current' },
  layers: 'visible', bg: 'transparent', bgCustom: '#222034', trim: false,
  grid: false, gridColor: '#000000', gridMajor: 0,
  sheetLayout: 'horizontal', sheetCols: 4, sheetPadding: 0, sheetSpacing: 0, sheetJson: true,
  gifLoop: 'forever', gifAlpha: 128,
  svgShape: 'view', svgMerge: true,
  codeFormat: 'css', cssSize: 4, monoThreshold: 128, monoInvert: false,
});

const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};
const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
const hex6 = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);

function normalizeSettings(r = {}) {
  const d = DEFAULTS, fr = r.frames && typeof r.frames === 'object' ? r.frames : {};
  const fm = ['current', 'all'];
  let scale = r.scale;
  if (scale !== 'auto' && scale !== 'fit') scale = Number.isInteger(scale) && scale >= 1 && scale <= 32 ? scale : d.scale;
  return {
    tab: pick(r.tab, TAB_IDS, d.tab),
    scale, fitPx: clampInt(r.fitPx, 8, 8192, d.fitPx),
    frames: { png: pick(fr.png, fm, d.frames.png), gif: pick(fr.gif, fm, d.frames.gif), code: pick(fr.code, fm, d.frames.code) },
    layers: pick(r.layers, ['visible', 'active'], d.layers),
    bg: pick(r.bg, ['transparent', 'white', 'black', 'custom'], d.bg),
    bgCustom: hex6(r.bgCustom, d.bgCustom),
    trim: !!r.trim,
    grid: !!r.grid, gridColor: hex6(r.gridColor, d.gridColor), gridMajor: clampInt(r.gridMajor, 0, 256, d.gridMajor),
    sheetLayout: pick(r.sheetLayout, ['horizontal', 'vertical', 'grid'], d.sheetLayout),
    sheetCols: clampInt(r.sheetCols, 1, 256, d.sheetCols),
    sheetPadding: clampInt(r.sheetPadding, 0, 256, d.sheetPadding),
    sheetSpacing: clampInt(r.sheetSpacing, 0, 256, d.sheetSpacing),
    sheetJson: r.sheetJson !== false,
    gifLoop: pick(r.gifLoop, ['forever', 'once'], d.gifLoop),
    gifAlpha: clampInt(r.gifAlpha, 1, 255, d.gifAlpha),
    svgShape: pick(r.svgShape, SVG_SHAPES.map((s) => s.value), d.svgShape),
    svgMerge: r.svgMerge !== false,
    codeFormat: pick(r.codeFormat, CODE_IDS, d.codeFormat),
    cssSize: clampInt(r.cssSize, 1, 64, d.cssSize),
    monoThreshold: clampInt(r.monoThreshold, 0, 255, d.monoThreshold),
    monoInvert: !!r.monoInvert,
  };
}
function loadSettings() {
  try { return normalizeSettings(JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}); }
  catch { return normalizeSettings({}); }
}
function persistSettings() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch { /* storage unavailable */ }
}
let S = normalizeSettings({});

// ------------------------------------------------------------------------------------------
// small helpers
// ------------------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANCELLED = Symbol('export-cancelled');
const hx2 = (n) => n.toString(16).padStart(2, '0');
const rgbHex = (c) => '#' + hx2(c & 255) + hx2((c >>> 8) & 255) + hx2((c >>> 16) & 255);
const num = (n) => { const r = Math.round(n * 1000) / 1000; return Object.is(r, -0) ? '0' : String(r); };
const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) { const k = n / 1024; return `${k < 10 ? k.toFixed(1) : Math.round(k)} KB`; }
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function byteSize(d) {
  if (d instanceof Blob) return d.size;
  if (typeof d === 'string') return new TextEncoder().encode(d).length;
  return d?.byteLength ?? 0;
}

/** Filename stem: keeps letters, digits, spaces, '.', '_' and '-'. Drops a trailing export extension. */
export function sanitizeFilename(name, fallback = 'gridloom') {
  let s = String(name ?? '').normalize('NFC').trim().replace(/\.(png|gif|svg|zip|json|txt|css|h|c)$/i, '');
  s = s.replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s || fallback;
}
function cIdent(name) {
  let s = String(name).replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  if (!s) s = 'sprite';
  if (/^[0-9]/.test(s) || C_KEYWORDS.has(s)) s = 'img_' + s;
  return s;
}
const C_KEYWORDS = new Set(['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern',
  'float', 'for', 'goto', 'if', 'int', 'long', 'register', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch',
  'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', 'bool', 'true', 'false', 'inline', 'new', 'delete', 'class']);
function cssIdent(name) {
  let s = String(name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (!s || /^[0-9-]/.test(s)) s = 'px-' + s;
  return s.replace(/-+$/, '') || 'px-art';
}

/** Integer export scale. scale: number | 'auto' (longest side >= 512 px) | 'fit' (longest side <= fitPx). */
export function resolveScale(scale, w, h, fitPx = 512) {
  const longest = Math.max(1, w, h);
  if (scale === 'auto') return Math.max(1, Math.ceil(AUTO_TARGET / longest));
  if (scale === 'fit') return Math.max(1, Math.floor(fitPx / longest));
  return Math.max(1, Math.min(64, Math.round(Number(scale)) || 1));
}

// ------------------------------------------------------------------------------------------
// gathering pixels
// ------------------------------------------------------------------------------------------
function alphaBBox(list, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (const px of list) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (px[row + x] >>> 24) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
function cropPixels(px, w, x, y, cw, ch) {
  const out = new Uint32Array(cw * ch);
  for (let r = 0; r < ch; r++) out.set(px.subarray((y + r) * w + x, (y + r) * w + x + cw), r * cw);
  return out;
}

/**
 * Composite the frames to export at 1x.
 * opts: { frames: 'current'|'all', layers: 'visible'|'active', trim: bool, doc }
 * -> { width, height, frames: [{ id, index, duration, pixels }], offsetX, offsetY, fullWidth, fullHeight, empty, trimmedEmpty, activeIndex }
 */
export function gatherFrames({ frames = 'current', layers = 'visible', trim = false, doc = state.doc } = {}) {
  const active = doc.frames.find((f) => f.id === doc.activeFrame) || doc.frames[0];
  const list = frames === 'all' ? doc.frames.slice() : [active];
  const copts = layers === 'active'
    ? { doc, includeHidden: true, layerFilter: (l) => l.id === doc.activeLayer }
    : { doc };
  const W = doc.width, H = doc.height;
  const raw = list.map((f) => compositeFrame(f.id, { ...copts }));
  const bb = alphaBBox(raw, W, H);
  let x = 0, y = 0, w = W, hgt = H;
  if (trim && bb) ({ x, y, w, h: hgt } = bb);
  const cropped = x !== 0 || y !== 0 || w !== W || hgt !== H;
  return {
    width: w, height: hgt, offsetX: x, offsetY: y, fullWidth: W, fullHeight: H,
    empty: !bb, trimmedEmpty: trim && !bb,
    activeIndex: Math.max(0, list.indexOf(active)),
    frames: raw.map((px, i) => ({
      id: list[i].id, index: doc.frames.indexOf(list[i]), duration: list[i].duration,
      pixels: cropped ? cropPixels(px, W, x, y, w, hgt) : px,
    })),
  };
}

/** Flatten onto an opaque background colour (null = keep transparency). */
function applyBackground(px, bg) {
  if (bg == null) return px;
  const out = new Uint32Array(px.length);
  for (let i = 0; i < px.length; i++) {
    const c = px[i];
    out[i] = c === 0 ? bg : (c >>> 24) === 255 ? c : blendPixel(bg, c);
  }
  return out;
}
/** GIF-style 1-bit alpha (for previews). */
function thresholdAlpha(px, thr) {
  const out = new Uint32Array(px.length);
  for (let i = 0; i < px.length; i++) { const c = px[i]; out[i] = (c >>> 24) < thr ? 0 : (c | 0xff000000) >>> 0; }
  return out;
}
function backgroundPacked(set) {
  if (set.bg === 'white') return rgba(255, 255, 255);
  if (set.bg === 'black') return rgba(0, 0, 0);
  if (set.bg === 'custom') { const p = hexToPacked(set.bgCustom); return p == null ? rgba(0, 0, 0) : (p | 0xff000000) >>> 0; }
  return null;
}

// ------------------------------------------------------------------------------------------
// grid lines (pattern printouts)
// ------------------------------------------------------------------------------------------
/**
 * Which output pixels along one axis are grid lines: Uint8Array(n*s), 1 = line.
 * Lines sit on every cell boundary (incl. the outer border); every `majorEvery` cells
 * (counted from the document origin via `offset`) the line is 2 px.
 */
export function gridLineMap(n, s, majorEvery = 0, offset = 0) {
  const len = n * s, m = new Uint8Array(len);
  if (!len) return m;
  for (let k = 0; k <= n; k++) {
    const p = k === n ? len - 1 : k * s;
    m[p] = 1;
    if (majorEvery > 0 && (k + offset) % majorEvery === 0 && len > 1) {
      if (k === 0) m[1] = 1; else if (k === n) m[len - 2] = 1; else m[p - 1] = 1;
    }
  }
  return m;
}
function drawGrid(g, w, h, s, grid, dx = 0, dy = 0) {
  const W = w * s, H = h * s;
  const gx = gridLineMap(w, s, grid.majorEvery, grid.offsetX), gy = gridLineMap(h, s, grid.majorEvery, grid.offsetY);
  g.fillStyle = packedToCss(grid.color);
  for (let x = 0; x < W;) { if (!gx[x]) { x++; continue; } let e = x; while (e < W && gx[e]) e++; g.fillRect(dx + x, dy, e - x, H); x = e; }
  for (let y = 0; y < H;) { if (!gy[y]) { y++; continue; } let e = y; while (e < H && gy[e]) e++; g.fillRect(dx, dy + y, W, e - y); y = e; }
}
/** Packed pixels -> canvas at integer scale, with optional grid lines (only at scale >= 4). */
function frameCanvas(px, w, h, s, grid) {
  const c = pixelsToCanvas(px, w, h, s);
  if (grid && s >= GRID_MIN_SCALE) drawGrid(c.getContext('2d'), w, h, s, grid);
  return c;
}

// ------------------------------------------------------------------------------------------
// ZIP (STORE, no compression) + CRC32
// ------------------------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** makeZip([{ name, data: Uint8Array | ArrayBuffer | string }], { date }) -> Uint8Array (stored entries, UTF-8 names). */
export function makeZip(files, { date = new Date() } = {}) {
  const enc = new TextEncoder();
  const yr = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosTime = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((yr - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  const entries = files.map((f) => {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
    const name = enc.encode(String(f.name).replace(/\\/g, '/').replace(/^\/+/, ''));
    return { name, data, crc: crc32(data) };
  });
  let total = 22;
  for (const e of entries) total += 30 + e.name.length + e.data.length + 46 + e.name.length;
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  let p = 0;
  const u16 = (v) => { dv.setUint16(p, v, true); p += 2; };
  const u32 = (v) => { dv.setUint32(p, v >>> 0, true); p += 4; };
  for (const e of entries) {
    e.offset = p;
    u32(0x04034b50); u16(20); u16(0x0800); u16(0); u16(dosTime); u16(dosDate);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.name.length); u16(0);
    out.set(e.name, p); p += e.name.length;
    out.set(e.data, p); p += e.data.length;
  }
  const cdStart = p;
  for (const e of entries) {
    u32(0x02014b50); u16(20); u16(20); u16(0x0800); u16(0); u16(dosTime); u16(dosDate);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.name.length); u16(0); u16(0); u16(0); u16(0); u32(0);
    u32(e.offset);
    out.set(e.name, p); p += e.name.length;
  }
  const cdSize = p - cdStart;
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length); u32(cdSize); u32(cdStart); u16(0);
  return out;
}

// ------------------------------------------------------------------------------------------
// GIF89a encoder
// ------------------------------------------------------------------------------------------
class ByteWriter {
  constructor(cap = 1 << 16) { this.buf = new Uint8Array(cap); this.len = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const b = new Uint8Array(cap); b.set(this.buf.subarray(0, this.len)); this.buf = b;
  }
  byte(v) { this.ensure(1); this.buf[this.len++] = v & 255; }
  u16(v) { this.ensure(2); this.buf[this.len++] = v & 255; this.buf[this.len++] = (v >> 8) & 255; }
  bytes(a) { this.ensure(a.length); this.buf.set(a, this.len); this.len += a.length; }
  str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  result() { return this.buf.slice(0, this.len); }
}

/**
 * Median-cut colour quantiser. entries: [[rgb24, count], ...] -> { palette: [rgb24], lookup: Map(rgb24 -> index) }.
 * rgb24 uses the packed layout (r = low byte).
 */
export function medianCut(entries, max) {
  const n = entries.length;
  const ch = [new Uint8Array(n), new Uint8Array(n), new Uint8Array(n)];
  const cnt = new Float64Array(n), ids = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const c = entries[i][0];
    ch[0][i] = c & 255; ch[1][i] = (c >>> 8) & 255; ch[2][i] = (c >>> 16) & 255;
    cnt[i] = entries[i][1]; ids[i] = i;
  }
  const makeBox = (lo, hi) => {
    const mn = [255, 255, 255], mx = [0, 0, 0];
    let total = 0;
    for (let j = lo; j < hi; j++) {
      const id = ids[j]; total += cnt[id];
      for (let k = 0; k < 3; k++) { const v = ch[k][id]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    }
    const r = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    const axis = r[1] >= r[0] && r[1] >= r[2] ? 1 : r[0] >= r[2] ? 0 : 2;
    return { lo, hi, total, axis, range: r[axis] };
  };
  const boxes = [makeBox(0, n)];
  while (boxes.length < max) {
    let best = -1, bestScore = -1;
    for (let b = 0; b < boxes.length; b++) {
      const bx = boxes[b];
      if (bx.hi - bx.lo < 2 || bx.range === 0) continue;
      const score = bx.range * Math.sqrt(bx.total);
      if (score > bestScore) { bestScore = score; best = b; }
    }
    if (best < 0) break;
    const bx = boxes[best], axis = ch[bx.axis];
    ids.subarray(bx.lo, bx.hi).sort((a, b) => axis[a] - axis[b]);
    let acc = 0, m = bx.lo + 1;
    const half = bx.total / 2;
    for (let j = bx.lo; j < bx.hi - 1; j++) { acc += cnt[ids[j]]; if (acc >= half) { m = j + 1; break; } m = j + 2; }
    m = Math.max(bx.lo + 1, Math.min(bx.hi - 1, m));
    boxes.splice(best, 1, makeBox(bx.lo, m), makeBox(m, bx.hi));
  }
  const palette = [], lookup = new Map();
  boxes.forEach((bx, bi) => {
    let r = 0, g = 0, b = 0, t = 0;
    for (let j = bx.lo; j < bx.hi; j++) {
      const id = ids[j], w = cnt[id];
      r += ch[0][id] * w; g += ch[1][id] * w; b += ch[2][id] * w; t += w;
      lookup.set(entries[id][0], bi);
    }
    t = t || 1;
    palette.push((Math.round(r / t) | (Math.round(g / t) << 8) | (Math.round(b / t) << 16)) >>> 0);
  });
  return { palette, lookup };
}

/** LZW-compress colour indices into GIF image data sub-blocks (terminated). */
function lzwEncode(indices, minCodeSize, out, dict) {
  const clear = 1 << minCodeSize, eoi = clear + 1, alpha = clear;
  dict.fill(0, 0, 4096 * alpha);
  let codeSize = minCodeSize + 1, next = eoi + 1;
  let cur = 0, nbits = 0, blen = 0;
  const block = new Uint8Array(255);
  const flush = () => { out.byte(blen); out.bytes(block.subarray(0, blen)); blen = 0; };
  const emit = (code) => {
    cur |= code << nbits; nbits += codeSize;
    while (nbits >= 8) { block[blen++] = cur & 255; if (blen === 255) flush(); cur >>>= 8; nbits -= 8; }
  };
  out.byte(minCodeSize);
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * alpha + k;
    const c = dict[key];
    if (c !== 0) { prefix = c; continue; }
    emit(prefix);
    if (next >= (1 << codeSize) && codeSize < 12) codeSize++;
    if (next < 4096) dict[key] = next++;
    else { emit(clear); dict.fill(0, 0, 4096 * alpha); codeSize = minCodeSize + 1; next = eoi + 1; }
    prefix = k;
  }
  emit(prefix);
  if (next >= (1 << codeSize) && codeSize < 12) codeSize++;
  emit(eoi);
  if (nbits > 0) { block[blen++] = cur & 255; if (blen === 255) flush(); }
  if (blen) flush();
  out.byte(0);
}

function scaleIndices(src, w, h, s, dst, gx, gy, gi) {
  const W = w * s;
  if (s === 1 && !gx) { dst.set(src); return dst; }
  for (let y = 0; y < h; y++) {
    const base = y * s * W;
    for (let x = 0; x < w; x++) { const o = base + x * s; dst.fill(src[y * w + x], o, o + s); }
    if (gx) for (let X = 0; X < W; X++) if (gx[X]) dst[base + X] = gi;
    for (let r = 1; r < s; r++) dst.copyWithin(base + r * W, base, base + W);
    if (gy) for (let r = 0; r < s; r++) if (gy[y * s + r]) dst.fill(gi, base + r * W, base + (r + 1) * W);
  }
  return dst;
}

function* gifGenerator(frames, width, height, opts, out) {
  const s = Math.max(1, Math.round(opts.scale || 1));
  const W = width * s, H = height * s;
  if (!frames.length) throw new Error('No frames to encode');
  if (W > 65535 || H > 65535) throw new Error('GIF is too large');
  const thr = clampInt(opts.alphaThreshold ?? 128, 1, 255, 128);
  const grid = opts.grid && s >= GRID_MIN_SCALE ? opts.grid : null;
  const info = opts.info || {};

  // 1) colours across all frames (at 1x)
  const counts = new Map();
  let hasTransparent = false;
  for (const f of frames) {
    const px = f.pixels;
    let last = -1, run = 0;
    for (let i = 0; i < px.length; i++) {
      const c = px[i];
      if ((c >>> 24) < thr) { hasTransparent = true; continue; }
      const rgb = c & 0xffffff;
      if (rgb === last) { run++; continue; }
      if (run) counts.set(last, (counts.get(last) || 0) + run);
      last = rgb; run = 1;
    }
    if (run) counts.set(last, (counts.get(last) || 0) + run);
  }
  const gridRgb = grid ? grid.color & 0xffffff : -1;
  if (grid) counts.delete(gridRgb);
  const limit = 256 - (hasTransparent ? 1 : 0) - (grid ? 1 : 0);
  const uniq = [...counts.entries()];
  let palette, lookup;
  info.colors = uniq.length + (grid ? 1 : 0);
  if (uniq.length <= limit) {
    palette = uniq.map((e) => e[0]);
    lookup = new Map(palette.map((c, i) => [c, i]));
    info.quantized = false;
  } else {
    ({ palette, lookup } = medianCut(uniq, limit));
    info.quantized = true;
  }
  if (grid) { lookup.set(gridRgb, palette.length); palette.push(gridRgb); }
  if (!palette.length) palette.push(0);
  const transIndex = hasTransparent ? palette.length : -1;
  const used = palette.length + (hasTransparent ? 1 : 0);
  let bits = 1;
  while ((1 << bits) < used) bits++;
  const tableSize = 1 << bits;
  const minCodeSize = Math.max(2, bits);
  info.paletteSize = palette.length;
  info.transparent = hasTransparent;

  // 2) header, logical screen, global colour table, loop extension
  out.str('GIF89a');
  out.u16(W); out.u16(H);
  out.byte(0x80 | (7 << 4) | (bits - 1));
  out.byte(hasTransparent ? transIndex : 0);
  out.byte(0);
  for (let i = 0; i < tableSize; i++) {
    const c = i < palette.length ? palette[i] : 0;
    out.byte(c & 255); out.byte((c >>> 8) & 255); out.byte((c >>> 16) & 255);
  }
  const loop = opts.loop === undefined ? true : opts.loop;
  if (frames.length > 1 && loop !== false) {
    out.byte(0x21); out.byte(0xff); out.byte(11); out.str('NETSCAPE2.0');
    out.byte(3); out.byte(1); out.u16(loop === true ? 0 : clampInt(loop, 0, 65535, 0)); out.byte(0);
  }

  // 3) frames
  const gx = grid ? gridLineMap(width, s, grid.majorEvery || 0, grid.offsetX || 0) : null;
  const gy = grid ? gridLineMap(height, s, grid.majorEvery || 0, grid.offsetY || 0) : null;
  const gi = grid ? lookup.get(gridRgb) : 0;
  const dict = new Int16Array(4096 * (1 << minCodeSize));
  const idx1 = new Uint8Array(width * height);
  let bufA = new Uint8Array(W * H), bufB = hasTransparent ? null : new Uint8Array(W * H);
  let prev = null;
  for (let fi = 0; fi < frames.length; fi++) {
    const f = frames[fi], px = f.pixels;
    let lastC = -1, lastI = 0;
    for (let i = 0; i < px.length; i++) {
      const c = px[i];
      if ((c >>> 24) < thr) { idx1[i] = transIndex; continue; }
      const rgb = c & 0xffffff;
      if (rgb !== lastC) { lastC = rgb; lastI = lookup.get(rgb) ?? 0; }
      idx1[i] = lastI;
    }
    const cur = scaleIndices(idx1, width, height, s, bufA, gx, gy, gi);
    let rx = 0, ry = 0, rw = W, rh = H;
    if (!hasTransparent && prev) {
      // opaque animation: only re-send the rectangle that changed (disposal 1 keeps the rest)
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) if (cur[row + x] !== prev[row + x]) {
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y;
        }
      }
      if (x1 < 0) { rw = 1; rh = 1; } else { rx = x0; ry = y0; rw = x1 - x0 + 1; rh = y1 - y0 + 1; }
    }
    let data = cur;
    if (rw !== W || rh !== H) {
      data = new Uint8Array(rw * rh);
      for (let r = 0; r < rh; r++) data.set(cur.subarray((ry + r) * W + rx, (ry + r) * W + rx + rw), r * rw);
    }
    const delay = Math.max(2, Math.round((f.delay ?? f.duration ?? 100) / 10));
    // Graphic Control Extension
    out.byte(0x21); out.byte(0xf9); out.byte(4);
    out.byte(((hasTransparent ? 2 : 1) << 2) | (hasTransparent ? 1 : 0));
    out.u16(Math.min(65535, delay));
    out.byte(hasTransparent ? transIndex : 0);
    out.byte(0);
    // Image Descriptor (no local colour table, not interlaced)
    out.byte(0x2c); out.u16(rx); out.u16(ry); out.u16(rw); out.u16(rh); out.byte(0);
    lzwEncode(data, minCodeSize, out, dict);
    if (!hasTransparent) { prev = cur; const t = bufA; bufA = bufB; bufB = t; }
    yield fi;
  }
  out.byte(0x3b);
}

/**
 * encodeGif(frames, width, height, opts) -> Uint8Array (GIF89a)
 * frames: [{ pixels: Uint32Array(width*height) packed, delay|duration: ms }]
 * opts: { scale = 1 (integer upscale), loop = true (forever) | false (play once) | n (repeat count),
 *         alphaThreshold = 128 (alpha below -> transparent), grid: { color: packed, majorEvery, offsetX, offsetY } | null
 *         (drawn at scale >= 4), info: {} (filled with colors / paletteSize / quantized / transparent) }
 */
export function encodeGif(frames, width, height, opts = {}) {
  const out = new ByteWriter();
  const it = gifGenerator(frames, width, height, opts, out);
  while (!it.next().done);
  return out.result();
}
async function encodeGifAsync(frames, width, height, opts, isCancelled) {
  const out = new ByteWriter();
  const it = gifGenerator(frames, width, height, opts, out);
  let t = performance.now();
  while (!it.next().done) {
    if (performance.now() - t > 24) {
      await sleep(0);
      if (isCancelled?.()) throw CANCELLED;
      t = performance.now();
    }
  }
  return out.result();
}

// ------------------------------------------------------------------------------------------
// sprite sheets
// ------------------------------------------------------------------------------------------
/** layoutSpriteSheet(count, frameW, frameH, { layout: 'horizontal'|'vertical'|'grid', columns, padding, spacing }) */
export function layoutSpriteSheet(count, fw, fh, { layout = 'horizontal', columns = 4, padding = 0, spacing = 0 } = {}) {
  count = Math.max(1, count | 0);
  const cols = layout === 'vertical' ? 1 : layout === 'grid' ? Math.max(1, Math.min(count, columns | 0 || 1)) : count;
  const rows = Math.ceil(count / cols);
  const width = padding * 2 + cols * fw + (cols - 1) * spacing;
  const height = padding * 2 + rows * fh + (rows - 1) * spacing;
  const rects = [];
  for (let i = 0; i < count; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    rects.push({ x: padding + c * (fw + spacing), y: padding + r * (fh + spacing), w: fw, h: fh });
  }
  return { width, height, cols, rows, rects };
}

/**
 * buildSpriteSheet(frames, w, h, opts) -> { canvas, width, height, rects, json }
 * frames: [{ pixels (w*h, 1x), duration }]; opts: { scale, layout, columns, padding, spacing, background (packed|null),
 * grid, name, image (file name for meta), trim: { x, y, fullWidth, fullHeight } | null, layers: [...] }
 */
export function buildSpriteSheet(frames, w, h, opts = {}) {
  const s = Math.max(1, opts.scale | 0 || 1), bg = opts.background ?? null;
  const L = layoutSpriteSheet(frames.length, w * s, h * s, opts);
  const canvas = document.createElement('canvas');
  canvas.width = L.width; canvas.height = L.height;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  if (bg != null) { g.fillStyle = packedToCss(bg); g.fillRect(0, 0, L.width, L.height); }
  frames.forEach((f, i) => {
    const r = L.rects[i];
    g.drawImage(frameCanvas(applyBackground(f.pixels, bg), w, h, s, opts.grid), r.x, r.y);
  });
  const name = opts.name || 'sprite', t = opts.trim;
  const json = {
    frames: frames.map((f, i) => ({
      filename: `${name} ${i}.png`,
      frame: { x: L.rects[i].x, y: L.rects[i].y, w: w * s, h: h * s },
      rotated: false,
      trimmed: !!(t && (t.fullWidth !== w || t.fullHeight !== h)),
      spriteSourceSize: { x: (t?.x || 0) * s, y: (t?.y || 0) * s, w: w * s, h: h * s },
      sourceSize: { w: (t?.fullWidth ?? w) * s, h: (t?.fullHeight ?? h) * s },
      duration: f.duration ?? 100,
    })),
    meta: {
      app: 'Gridloom Studio', version: '1.0', image: opts.image || `${name}.png`, format: 'RGBA8888',
      size: { w: L.width, h: L.height }, scale: String(s), frameTags: [], layers: opts.layers || [], slices: [],
    },
  };
  return { canvas, width: L.width, height: L.height, rects: L.rects, json };
}

// ------------------------------------------------------------------------------------------
// SVG
// ------------------------------------------------------------------------------------------
const ROUNDED_INSET = 0.04, ROUNDED_RX = 0.2, DOT_R = 0.45, BEAD_R = 0.46, BEAD_HOLE = 0.17;
const circlePath = (cx, cy, r) => `M${num(cx - r)} ${num(cy)}a${num(r)} ${num(r)} 0 1 0 ${num(2 * r)} 0a${num(r)} ${num(r)} 0 1 0 ${num(-2 * r)} 0z`;

/**
 * buildSvg(pixels, w, h, opts) -> SVG markup string.
 * opts: { style: 'square'|'stitch'|'rounded'|'round'|'bead', cell: px per cell, merge: merge horizontal runs (squares),
 *         background: packed|null, grid: { color, majorEvery, offsetX, offsetY } | null, title, stats: {} (gets .shapes) }
 */
export function buildSvg(pixels, w, h, opts = {}) {
  const { style = 'square', cell = 1, merge = true, background = null, grid = null, title = '' } = opts;
  const square = style === 'square' || style === 'stitch';
  const groups = new Map();
  let shapes = 0;
  const add = (c, part) => { let g = groups.get(c); if (!g) groups.set(c, (g = [])); g.push(part); shapes++; };
  const side = num(1 - 2 * ROUNDED_INSET);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w;) {
      const c = pixels[y * w + x];
      if ((c >>> 24) === 0) { x++; continue; }
      let run = 1;
      if (square && merge) while (x + run < w && pixels[y * w + x + run] === c) run++;
      if (square) add(c, `<rect x="${x}" y="${y}" width="${run}" height="1"/>`);
      else if (style === 'rounded') add(c, `<rect x="${num(x + ROUNDED_INSET)}" y="${num(y + ROUNDED_INSET)}" width="${side}" height="${side}" rx="${ROUNDED_RX}"/>`);
      else if (style === 'round') add(c, `<circle cx="${num(x + 0.5)}" cy="${num(y + 0.5)}" r="${DOT_R}"/>`);
      else add(c, circlePath(x + 0.5, y + 0.5, BEAD_R) + circlePath(x + 0.5, y + 0.5, BEAD_HOLE));
      x += run;
    }
  }
  if (opts.stats) opts.stats.shapes = shapes;
  const cs = Math.max(0.001, Number(cell) || 1);
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n';
  s += `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w * cs)}" height="${num(h * cs)}" viewBox="0 0 ${w} ${h}"${square ? ' shape-rendering="crispEdges"' : ''}>\n`;
  if (title) s += `<title>${xmlEsc(title)}</title>\n`;
  if (background != null) s += `<rect width="${w}" height="${h}" fill="${rgbHex(background)}"/>\n`;
  for (const [c, parts] of groups) {
    const a = c >>> 24;
    const op = a < 255 ? ` fill-opacity="${num(a / 255)}"` : '';
    if (style === 'bead') s += `<path fill="${rgbHex(c)}"${op} fill-rule="evenodd" d="${parts.join('')}"/>\n`;
    else s += `<g fill="${rgbHex(c)}"${op}>${parts.join('')}</g>\n`;
  }
  if (grid) {
    const sw = Math.min(0.1, 1 / cs);
    // keep the outer border fully inside the viewBox (inset by half the line width)
    const pos = (k, n, half) => (k === 0 ? half : k === n ? n - half : k);
    let minor = '', major = '';
    const isMajor = (k, off) => grid.majorEvery > 0 && (k + off) % grid.majorEvery === 0;
    for (let k = 0; k <= h; k++) {
      const M = isMajor(k, grid.offsetY || 0), d = `M0 ${num(pos(k, h, M ? sw : sw / 2))}H${w}`;
      if (M) major += d; else minor += d;
    }
    for (let k = 0; k <= w; k++) {
      const M = isMajor(k, grid.offsetX || 0), d = `M${num(pos(k, w, M ? sw : sw / 2))} 0V${h}`;
      if (M) major += d; else minor += d;
    }
    const col = rgbHex(grid.color);
    if (minor) s += `<path d="${minor}" fill="none" stroke="${col}" stroke-width="${num(sw)}" shape-rendering="crispEdges"/>\n`;
    if (major) s += `<path d="${major}" fill="none" stroke="${col}" stroke-width="${num(sw * 2)}" shape-rendering="crispEdges"/>\n`;
  }
  return s + '</svg>\n';
}

// ------------------------------------------------------------------------------------------
// code snippets
// ------------------------------------------------------------------------------------------
const ART_CHARS = [...new Set('#@%&*+=o~^:;!?$<>|XOABCDEFGHIJKLMNPQRSTUVWYZabcdefghijkmnpqrstuvwyz23456789')];
const overBlack = (c) => {
  const a = c >>> 24;
  if (a === 255) return c;
  const k = a / 255;
  return rgba(Math.round((c & 255) * k), Math.round(((c >>> 8) & 255) * k), Math.round(((c >>> 16) & 255) * k));
};
const to565 = (c) => { const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255; return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3); };
const to888 = (c) => (((c & 255) << 16) | (((c >>> 8) & 255) << 8) | ((c >>> 16) & 255)) >>> 0;
const luma = (c) => 0.299 * (c & 255) + 0.587 * ((c >>> 8) & 255) + 0.114 * ((c >>> 16) & 255);
const hexLit = (v, digits) => '0x' + v.toString(16).toUpperCase().padStart(digits, '0');
function wrapList(items, perLine, indent) {
  const lines = [];
  for (let i = 0; i < items.length; i += perLine) lines.push(indent + items.slice(i, i + perLine).join(', ') + (i + perLine < items.length ? ',' : ''));
  return lines.join('\n');
}
/** 1-bit monochrome bit for a pixel (image2cpp style: brightness over black > threshold, optional invert). */
export function monoBit(c, threshold = 128, invert = false) {
  const on = luma(overBlack(c)) > threshold;
  return invert ? !on : on;
}

/**
 * buildCode(frames, w, h, opts) -> { text, ext, note }
 * frames: [{ pixels (w*h packed, already flattened onto the background if any), duration }]
 * opts: { format: 'css'|'c565'|'c888'|'c1bit'|'json'|'text', name, cssSize, threshold, invert }
 */
export function buildCode(frames, w, h, opts = {}) {
  const { format = 'css', name = 'sprite', cssSize = 4, threshold = 128, invert = false } = opts;
  const n = frames.length, multi = n > 1;
  if (format === 'css') {
    const s = Math.max(1, cssSize | 0), cls = cssIdent(name);
    const shadow = (px) => {
      const parts = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const c = px[y * w + x];
        if (c >>> 24) parts.push(`${(x + 1) * s}px ${(y + 1) * s}px ${packedToHex(c)}`);
      }
      return parts.length ? parts.join(',\n    ') : 'none';
    };
    const total = frames.reduce((a, f) => a + (f.duration || 100), 0);
    let t = `/* ${name} — ${w}×${h} pixel art, ${s}px per cell${multi ? `, ${n} frames` : ''}.\n   Usage: <div class="${cls}"></div> */\n`;
    t += `.${cls} {\n  position: relative;\n  width: ${w * s}px;\n  height: ${h * s}px;\n}\n`;
    t += `.${cls}::after {\n  content: '';\n  position: absolute;\n  top: ${-s}px;\n  left: ${-s}px;\n  width: ${s}px;\n  height: ${s}px;\n`;
    t += `  box-shadow:\n    ${shadow(frames[0].pixels)};\n`;
    if (multi) t += `  animation: ${cls}-play ${total}ms step-end infinite;\n`;
    t += '}\n';
    if (multi) {
      t += `@keyframes ${cls}-play {\n`;
      let acc = 0;
      for (const f of frames) {
        t += `  ${num((acc / total) * 100)}% {\n    box-shadow:\n    ${shadow(f.pixels)};\n  }\n`;
        acc += f.duration || 100;
      }
      t += '}\n';
      t += `@media (prefers-reduced-motion: reduce) {\n  .${cls}::after { animation: none; }\n}\n`;
    }
    return { text: t, ext: '.txt' };
  }
  if (format === 'c565' || format === 'c888' || format === 'c1bit') {
    const id = cIdent(name), ID = id.toUpperCase();
    const lines = [];
    const bpr = Math.ceil(w / 8);
    const desc = format === 'c565' ? 'RGB565, one uint16_t per pixel'
      : format === 'c888' ? 'RGB888 as 0x00RRGGBB, one uint32_t per pixel'
        : `1-bit, rows packed MSB-first (${bpr} byte${bpr > 1 ? 's' : ''} per row), threshold ${threshold}${invert ? ', inverted' : ''}`;
    lines.push(`// ${name} — ${w}x${h}${multi ? `, ${n} frames` : ''}, ${desc}.`);
    lines.push('// Row-major, top-left pixel first. Transparent pixels are flattened onto black (pick a background to change that).');
    if (format === 'c1bit') lines.push(`// Adafruit GFX: display.drawBitmap(x, y, ${id}${multi ? '[frame]' : ''}, ${ID}_WIDTH, ${ID}_HEIGHT, SSD1306_WHITE);`);
    lines.push('#include <stdint.h>', '#ifndef PROGMEM', '#define PROGMEM', '#endif', '');
    lines.push(`#define ${ID}_WIDTH ${w}`, `#define ${ID}_HEIGHT ${h}`);
    if (multi) lines.push(`#define ${ID}_FRAMES ${n}`);
    const type = format === 'c565' ? 'uint16_t' : format === 'c888' ? 'uint32_t' : 'uint8_t';
    const size = format === 'c1bit' ? `${bpr * h}` : `${ID}_WIDTH * ${ID}_HEIGHT`;
    const perLine = format === 'c565' ? 12 : format === 'c888' ? 8 : Math.max(1, Math.min(16, bpr >= 2 ? bpr * Math.max(1, Math.floor(12 / bpr)) : 12));
    const values = (px) => {
      if (format === 'c1bit') {
        const out = [];
        for (let y = 0; y < h; y++) for (let b = 0; b < bpr; b++) {
          let v = 0;
          for (let k = 0; k < 8; k++) { const x = b * 8 + k; if (x < w && monoBit(px[y * w + x], threshold, invert)) v |= 0x80 >> k; }
          out.push(hexLit(v, 2));
        }
        return out;
      }
      return Array.from(px, (c) => (format === 'c565' ? hexLit(to565(overBlack(c)), 4) : hexLit(to888(overBlack(c)), 6)));
    };
    if (multi) {
      lines.push(`const ${type} ${id}[${ID}_FRAMES][${size}] PROGMEM = {`);
      frames.forEach((f, i) => {
        lines.push(`  { // frame ${i} (${f.duration || 100} ms)`);
        lines.push(wrapList(values(f.pixels), perLine, '    '));
        lines.push(`  }${i < n - 1 ? ',' : ''}`);
      });
      lines.push('};');
      lines.push(`const uint16_t ${id}_durations[${ID}_FRAMES] = { ${frames.map((f) => f.duration || 100).join(', ')} }; // ms`);
    } else {
      lines.push(`const ${type} ${id}[${size}] PROGMEM = {`);
      lines.push(wrapList(values(frames[0].pixels), perLine, '  '));
      lines.push('};');
    }
    return { text: lines.join('\n') + '\n', ext: '.txt' };
  }
  if (format === 'json') {
    const rowsOf = (px, ind) => {
      const rows = [];
      for (let y = 0; y < h; y++) {
        const r = [];
        for (let x = 0; x < w; x++) { const c = px[y * w + x]; r.push(c >>> 24 ? `"${packedToHex(c)}"` : 'null'); }
        rows.push(`${ind}[${r.join(', ')}]`);
      }
      return rows.join(',\n');
    };
    let t = `{\n  "name": ${JSON.stringify(name)},\n  "width": ${w},\n  "height": ${h},\n  "transparent": null,\n`;
    if (multi) {
      t += '  "frames": [\n';
      t += frames.map((f) => `    {\n      "duration": ${f.duration || 100},\n      "rows": [\n${rowsOf(f.pixels, '        ')}\n      ]\n    }`).join(',\n');
      t += '\n  ]\n}\n';
    } else {
      t += `  "rows": [\n${rowsOf(frames[0].pixels, '    ')}\n  ]\n}\n`;
    }
    return { text: t, ext: '.json' };
  }
  // text art
  const counts = new Map();
  for (const f of frames) for (const c of f.pixels) if (c >>> 24) counts.set(c, (counts.get(c) || 0) + 1);
  const colors = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const max = ART_CHARS.length;
  const assigned = colors.slice(0, max);
  const charOf = new Map(assigned.map(([c], i) => [c, ART_CHARS[i]]));
  let note = null;
  if (colors.length > max) {
    note = `${colors.length} colors — the rarest ${colors.length - max} use the nearest symbol`;
    for (const [c] of colors.slice(max)) {
      let best = assigned[0][0], bd = Infinity;
      const A = unpack(c);
      for (const [p] of assigned) {
        const B = unpack(p), d = (A.r - B.r) ** 2 + (A.g - B.g) ** 2 + (A.b - B.b) ** 2 + (A.a - B.a) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      charOf.set(c, charOf.get(best));
    }
  }
  const lines = [`${name} — ${w}×${h}${multi ? `, ${n} frames` : ''}`, '', 'Legend:', '  .  transparent'];
  for (const [c, k] of assigned) lines.push(`  ${charOf.get(c)}  ${packedToHex(c)}  (${k})`);
  if (note) lines.push(`  (${note})`);
  frames.forEach((f, i) => {
    lines.push('');
    if (multi) lines.push(`Frame ${i + 1} (${f.duration || 100} ms)`);
    for (let y = 0; y < h; y++) {
      let row = '';
      for (let x = 0; x < w; x++) { const c = f.pixels[y * w + x]; row += c >>> 24 ? charOf.get(c) : '.'; }
      lines.push(row);
    }
  });
  return { text: lines.join('\n') + '\n', ext: '.txt', note };
}

// ------------------------------------------------------------------------------------------
// export pipeline (settings -> files)
// ------------------------------------------------------------------------------------------
function sheetOptions(set) {
  return { layout: set.sheetLayout, columns: set.sheetCols, padding: set.sheetPadding, spacing: set.sheetSpacing };
}
function framesModeFor(set, tab) {
  if (tab === 'svg') return 'current';
  if (tab === 'sheet') return 'all';
  return set.frames[tab] || 'current';
}

/** Resolve everything an export needs: pixels, effective scale (within limits), background, grid. */
function prepare(set, tab = set.tab, { forceCurrent = false, memo = null } = {}) {
  const doc = state.doc;
  const mode = forceCurrent ? 'current' : framesModeFor(set, tab);
  // memo (dialog only): reuse composited frames until the document changes
  const key = memo ? `${memo.stamp}|${mode}|${set.layers}|${set.trim}` : null;
  let data;
  if (memo && memo.key === key && memo.doc === doc) data = memo.data;
  else {
    data = gatherFrames({ doc, frames: mode, layers: set.layers, trim: set.trim });
    if (memo) Object.assign(memo, { key, doc, data });
  }
  const notes = [];
  if (data.empty) notes.push(set.layers === 'active' ? 'The active layer is empty' : 'Nothing visible to export');
  const w = data.width, hgt = data.height, n = data.frames.length;
  const want = tab === 'code' ? 1 : resolveScale(set.scale, w, hgt, set.fitPx);
  let s = want;
  if (tab === 'sheet') {
    const so = sheetOptions(set);
    const fits = (k) => { const L = layoutSpriteSheet(n, w * k, hgt * k, so); return L.width <= MAX_SIDE && L.height <= MAX_SIDE && L.width * L.height <= MAX_AREA; };
    while (s > 1 && !fits(s)) s--;
    if (!fits(s)) notes.push('Sheet exceeds browser limits — try the grid layout');
  } else if (tab === 'png' || tab === 'gif') {
    const side = tab === 'gif' ? MAX_GIF_SIDE : MAX_SIDE;
    s = Math.max(1, Math.min(s, Math.floor(side / Math.max(w, hgt)), Math.floor(Math.sqrt(MAX_AREA / (w * hgt)))));
  }
  if (s < want) notes.push(`Scale limited to ${s}× (size limit)`);
  if (tab !== 'code' && set.scale === 'fit' && Math.max(w, hgt) > set.fitPx) notes.push(`Already larger than ${set.fitPx} px — exporting at 1×`);
  const gridSpec = set.grid ? {
    color: (hexToPacked(set.gridColor) ?? rgba(0, 0, 0)) | 0xff000000,
    majorEvery: set.gridMajor, offsetX: data.offsetX, offsetY: data.offsetY,
  } : null;
  if (gridSpec) gridSpec.color >>>= 0;
  const rasterGrid = gridSpec && s >= GRID_MIN_SCALE ? gridSpec : null;
  if (gridSpec && tab !== 'svg' && tab !== 'code' && !rasterGrid) notes.push(`Grid lines need a scale of ${GRID_MIN_SCALE}× or more`);
  return { data, s, want, bg: backgroundPacked(set), gridSpec, rasterGrid, notes };
}

function exportedLayersMeta(set) {
  const d = state.doc;
  const ls = set.layers === 'active' ? d.layers.filter((l) => l.id === d.activeLayer) : d.layers.filter((l) => l.visible);
  return ls.map((l) => ({ name: l.name, opacity: Math.round((l.opacity ?? 1) * 255), blendMode: l.blend || 'normal' }));
}

/**
 * Build the files for the current settings. Returns
 * { files: [{ name, data }], size, width, height, frames, notes, copy: { kind: 'image'|'text', canvas?, text? }, text?, svg? }
 */
async function buildOutput(set, base, isCancelled = () => false, memo = null) {
  const tab = set.tab;
  const P = prepare(set, tab, { memo });
  const { data, bg, s } = P;
  const w = data.width, hgt = data.height, n = data.frames.length;
  const res = { tab, files: [], size: 0, width: w * s, height: hgt * s, frames: n, notes: P.notes.slice(), copy: null };
  const check = () => { if (isCancelled()) throw CANCELLED; };

  if (tab === 'png') {
    if (n === 1) {
      const c = frameCanvas(applyBackground(data.frames[0].pixels, bg), w, hgt, s, P.rasterGrid);
      res.files.push({ name: `${base}.png`, data: await canvasToBlob(c) });
      res.copy = { kind: 'image', canvas: c };
    } else {
      const digits = Math.max(2, String(n).length), entries = [];
      for (let i = 0; i < n; i++) {
        check();
        const c = frameCanvas(applyBackground(data.frames[i].pixels, bg), w, hgt, s, P.rasterGrid);
        if (i === data.activeIndex) res.copy = { kind: 'image', canvas: c };
        const b = await canvasToBlob(c);
        entries.push({ name: `${base}_${String(i + 1).padStart(digits, '0')}.png`, data: new Uint8Array(await b.arrayBuffer()) });
      }
      check();
      res.files.push({ name: `${base}.zip`, data: makeZip(entries) });
    }
  } else if (tab === 'sheet') {
    const sheet = buildSpriteSheet(data.frames, w, hgt, {
      ...sheetOptions(set), scale: s, background: bg, grid: P.rasterGrid, name: base, image: `${base}.png`,
      trim: set.trim ? { x: data.offsetX, y: data.offsetY, fullWidth: data.fullWidth, fullHeight: data.fullHeight } : null,
      layers: exportedLayersMeta(set),
    });
    res.width = sheet.width; res.height = sheet.height;
    res.files.push({ name: `${base}.png`, data: await canvasToBlob(sheet.canvas) });
    if (set.sheetJson) res.files.push({ name: `${base}.json`, data: JSON.stringify(sheet.json, null, 2) + '\n' });
    res.copy = { kind: 'image', canvas: sheet.canvas };
  } else if (tab === 'gif') {
    const frames = data.frames.map((f) => ({ pixels: applyBackground(f.pixels, bg), delay: f.duration }));
    const info = {};
    const bytes = await encodeGifAsync(frames, w, hgt, {
      scale: s, loop: set.gifLoop === 'forever', alphaThreshold: set.gifAlpha, grid: P.rasterGrid, info,
    }, isCancelled);
    if (info.quantized) res.notes.push(`${info.colors} colors reduced to ${info.paletteSize} (median cut)`);
    res.files.push({ name: `${base}.gif`, data: bytes });
  } else if (tab === 'svg') {
    const style = set.svgShape === 'view' ? (state.view.cellStyle || 'square') : set.svgShape;
    const stats = {};
    const svg = buildSvg(data.frames[0].pixels, w, hgt, {
      style, cell: s, merge: set.svgMerge, background: bg, grid: P.gridSpec, title: base, stats,
    });
    res.svg = svg; res.shapes = stats.shapes;
    res.files.push({ name: `${base}.svg`, data: svg });
    res.copy = { kind: 'text', text: svg };
  } else {
    const frames = data.frames.map((f) => ({ pixels: applyBackground(f.pixels, bg), duration: f.duration }));
    const out = buildCode(frames, w, hgt, {
      format: set.codeFormat, name: base, cssSize: set.cssSize, threshold: set.monoThreshold, invert: set.monoInvert,
    });
    if (out.note) res.notes.push(out.note);
    res.text = out.text;
    res.width = w; res.height = hgt;
    res.files.push({ name: base + out.ext, data: out.text });
    res.copy = { kind: 'text', text: out.text };
  }
  res.size = res.files.reduce((a, f) => a + byteSize(f.data), 0);
  return res;
}

/**
 * Build export files without UI. settings: partial dialog settings, e.g.
 * { tab: 'gif', scale: 4, frames: { gif: 'all' }, bg: 'white', trim: true, ... } (merged over the last-used ones).
 * Resolves { files: [{ name, data }], size, width, height, frames, notes }.
 */
export function buildExport(settings = {}, name = state.doc?.name) {
  const merged = { ...S, ...settings, frames: { ...S.frames, ...(settings.frames || {}) } };
  return buildOutput(normalizeSettings(merged), sanitizeFilename(name));
}

// ------------------------------------------------------------------------------------------
// quick commands (no dialog)
// ------------------------------------------------------------------------------------------
function currentFrameCanvas() {
  const P = prepare(S, 'png', { forceCurrent: true });
  const f = P.data.frames[0];
  return frameCanvas(applyBackground(f.pixels, P.bg), P.data.width, P.data.height, P.s, P.rasterGrid);
}
async function quickExportPng() {
  try {
    const canvas = currentFrameCanvas();
    await saveFile(`${sanitizeFilename(state.doc.name)}.png`, await canvasToBlob(canvas));
  } catch (e) {
    console.warn('PNG export failed', e);
    toast('PNG export failed', { type: 'error' });
  }
}
function quickCopyImage() {
  let canvas;
  try { canvas = currentFrameCanvas(); } catch (e) { console.warn(e); toast('Could not render the image', { type: 'error' }); return; }
  copyImage(canvas);
}

// ------------------------------------------------------------------------------------------
// dialog
// ------------------------------------------------------------------------------------------
const ic = (inner) => svgIcon(inner, { size: 16 });
const IC = {
  save: ic('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  copy: ic('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>'),
  play: svgIcon('<path d="M7 4l13 8-13 8z"/>', { size: 14, fill: 'currentColor', sw: 0 }),
  pause: svgIcon('<path d="M7 4h3v16H7zM14 4h3v16h-3z"/>', { size: 14, fill: 'currentColor', sw: 0 }),
};

let dlg = null;

/** Open the export dialog (or switch the open one) on a tab: 'png' | 'sheet' | 'gif' | 'svg' | 'code'. */
export function openExportDialog(tab) {
  if (!state.doc) return null;
  if (tab && TAB_IDS.includes(tab)) S.tab = tab;
  if (dlg) { dlg.setTab(S.tab); return dlg; }
  dlg = createDialog();
  return dlg;
}

function createDialog() {
  let filename = sanitizeFilename(state.doc.name);
  let closed = false, busy = false, docStamp = 0;
  let cache = null, buildToken = 0, estimateTimer = 0, refreshTimer = 0;
  let anim = { timer: 0, frames: [], durations: [], idx: 0, playing: true };
  let media = null; // { el, w, h, vector }
  const memo = { stamp: 0, key: null, doc: null, data: null };
  let svgUrl = null;
  const offs = [];

  // ---------------- controls ----------------
  const row = (label, ...kids) => h('div', { class: 'ex-row' }, h('span', { class: 'ex-label' }, label), h('div', { class: 'ex-ctl' }, ...kids));
  const sec = (title, ...rows) => h('section', { class: 'ex-sec' }, title ? h('h3', { class: 'ex-sec-title' }, title) : null, ...rows);
  const numInput = (value, min, max, onVal, label) => {
    const el = h('input', { type: 'number', class: 'input ex-num', min, max, step: 1, value, 'aria-label': label, inputmode: 'numeric' });
    el.addEventListener('input', () => { if (el.value !== '' && Number.isFinite(Number(el.value))) onVal(clampInt(el.value, min, max, min)); });
    el.addEventListener('change', () => { const v = clampInt(el.value, min, max, min); el.value = v; onVal(v); });
    return el;
  };
  const switchEl = (checked, label, onVal) => {
    const input = h('input', { type: 'checkbox', class: 'switch', checked });
    input.addEventListener('change', () => onVal(input.checked));
    return { el: h('label', { class: 'ex-switch' }, input, h('span', {}, label)), input };
  };
  const colorPair = (value, label, onVal) => {
    const color = h('input', { type: 'color', class: 'ex-color', value, 'aria-label': label });
    const hex = h('input', { class: 'input ex-hex', value, maxlength: 9, spellcheck: 'false', autocomplete: 'off', 'aria-label': `${label} (hex)` });
    color.addEventListener('input', () => { hex.value = color.value; onVal(color.value); });
    const commit = () => {
      const p = hexToPacked(hex.value);
      if (p == null) { hex.value = color.value; return; }
      const v = packedToHex((p | 0xff000000) >>> 0);
      hex.value = v; color.value = v; onVal(v);
    };
    hex.addEventListener('change', commit);
    hex.addEventListener('input', () => { if (/^#?[0-9a-f]{6}$/i.test(hex.value.trim())) commit(); });
    return { el: h('span', { class: 'ex-colorpair' }, color, hex), set(v) { color.value = v; hex.value = v; } };
  };
  const set = (patch) => { Object.assign(S, patch); changed(); };

  const tabs = segmented({ choices: TABS, value: S.tab, onChange: (v) => setTab(v), ariaLabel: 'Export format' });
  tabs.el.classList.add('ex-tabs');
  tabs.el.querySelector('.seg-btn.on')?.setAttribute('autofocus', '');

  // scale
  const scaleSel = h('select', { class: 'select ex-scale', 'aria-label': 'Scale' },
    h('option', { value: 'auto' }, `Auto (≥ ${AUTO_TARGET} px)`),
    SCALE_OPTIONS.map((k) => h('option', { value: String(k) }, `${k}×`)),
    h('option', { value: 'fit' }, 'Fit longest side…'));
  scaleSel.value = String(S.scale);
  scaleSel.addEventListener('change', () => { const v = scaleSel.value; set({ scale: v === 'auto' || v === 'fit' ? v : Number(v) }); });
  const fitInput = numInput(S.fitPx, 8, 8192, (v) => set({ fitPx: v }), 'Longest side in pixels');
  const fitWrap = h('span', { class: 'ex-inline' }, fitInput, h('span', { class: 'ex-unit' }, 'px'));
  const scaleHint = h('span', { class: 'ex-hint' });
  const rowScale = row('Scale', scaleSel, fitWrap, scaleHint);

  // frames
  const framesSeg = segmented({
    choices: [{ value: 'current', label: 'Current' }, { value: 'all', label: 'All' }],
    value: S.frames[S.tab] || 'current', ariaLabel: 'Frames',
    onChange: (v) => { if (S.frames[S.tab] !== undefined) S.frames[S.tab] = v; changed(); },
  });
  const framesFixed = h('span', { class: 'ex-hint' });
  const rowFrames = row('Frames', framesSeg.el, framesFixed);

  // layers
  const layersSeg = segmented({
    choices: [{ value: 'visible', label: 'Visible merged' }, { value: 'active', label: 'Active layer' }],
    value: S.layers, ariaLabel: 'Layers', onChange: (v) => set({ layers: v }),
  });
  const rowLayers = row('Layers', layersSeg.el);

  // background
  const bgSeg = segmented({
    choices: [{ value: 'transparent', label: 'None', title: 'Transparent' }, { value: 'white', label: 'White' }, { value: 'black', label: 'Black' }, { value: 'custom', label: 'Custom' }],
    value: S.bg, ariaLabel: 'Background', onChange: (v) => set({ bg: v }),
  });
  const bgColor = colorPair(S.bgCustom, 'Background color', (v) => set({ bgCustom: v }));
  const rowBg = row('Background', bgSeg.el, bgColor.el);

  // trim + grid
  const trimSw = switchEl(S.trim, 'Trim transparent edges', (v) => set({ trim: v }));
  const rowTrim = row('', trimSw.el);
  const gridSw = switchEl(S.grid, 'Grid lines', (v) => set({ grid: v }));
  const gridColor = colorPair(S.gridColor, 'Grid line color', (v) => set({ gridColor: v }));
  const gridMajor = numInput(S.gridMajor, 0, 256, (v) => set({ gridMajor: v }), 'Bold line every N cells (0 = off)');
  const gridMore = h('div', { class: 'ex-sub' }, gridColor.el,
    h('label', { class: 'ex-inline ex-minor' }, h('span', {}, 'Bold every'), gridMajor, h('span', { class: 'ex-unit' }, 'cells')));
  const rowGrid = row('', h('div', { class: 'ex-stack' }, gridSw.el, gridMore));

  // sheet
  const layoutSeg = segmented({
    choices: [{ value: 'horizontal', label: 'Row' }, { value: 'vertical', label: 'Column' }, { value: 'grid', label: 'Grid' }],
    value: S.sheetLayout, ariaLabel: 'Sheet layout', onChange: (v) => set({ sheetLayout: v }),
  });
  const colsInput = numInput(S.sheetCols, 1, 256, (v) => set({ sheetCols: v }), 'Columns');
  const colsWrap = h('label', { class: 'ex-inline ex-minor' }, h('span', {}, 'Columns'), colsInput);
  const padInput = numInput(S.sheetPadding, 0, 256, (v) => set({ sheetPadding: v }), 'Padding in pixels');
  const spaceInput = numInput(S.sheetSpacing, 0, 256, (v) => set({ sheetSpacing: v }), 'Spacing in pixels');
  const jsonSw = switchEl(S.sheetJson, 'JSON metadata (Aseprite format)', (v) => set({ sheetJson: v }));
  const secSheet = sec('Sprite sheet',
    row('Layout', layoutSeg.el, colsWrap),
    row('Padding', h('span', { class: 'ex-inline' }, padInput, h('span', { class: 'ex-unit' }, 'px')),
      h('label', { class: 'ex-inline ex-minor' }, h('span', {}, 'Spacing'), spaceInput, h('span', { class: 'ex-unit' }, 'px'))),
    row('', jsonSw.el));

  // gif
  const loopSeg = segmented({
    choices: [{ value: 'forever', label: 'Loop forever' }, { value: 'once', label: 'Play once' }],
    value: S.gifLoop, ariaLabel: 'Looping', onChange: (v) => set({ gifLoop: v }),
  });
  const alphaOut = h('output', { class: 'range-out' }, String(S.gifAlpha));
  const alphaRange = h('input', { type: 'range', class: 'range ex-range', min: 1, max: 255, step: 1, value: S.gifAlpha, 'aria-label': 'Alpha threshold' });
  alphaRange.addEventListener('input', () => { alphaOut.textContent = alphaRange.value; set({ gifAlpha: Number(alphaRange.value) }); });
  const secGif = sec('GIF',
    row('Playback', loopSeg.el),
    row('Alpha cut', alphaRange, alphaOut),
    h('p', { class: 'ex-help' }, 'GIF has 1-bit transparency: pixels below the alpha cut become transparent. Frame delays come from each frame’s duration (20 ms minimum).'));

  // svg
  const shapeSel = h('select', { class: 'select', 'aria-label': 'Cell shape' }, SVG_SHAPES.map((o) => h('option', { value: o.value }, o.label)));
  shapeSel.value = S.svgShape;
  shapeSel.addEventListener('change', () => set({ svgShape: shapeSel.value }));
  const mergeSw = switchEl(S.svgMerge, 'Merge runs of equal color', (v) => set({ svgMerge: v }));
  const rowMerge = row('', mergeSw.el);
  const secSvg = sec('SVG', row('Shape', shapeSel), rowMerge);

  // code
  const fmtSel = h('select', { class: 'select ex-wide', 'aria-label': 'Code format' }, CODE_FORMATS.map((o) => h('option', { value: o.value }, o.label)));
  fmtSel.value = S.codeFormat;
  fmtSel.addEventListener('change', () => set({ codeFormat: fmtSel.value }));
  const cssSizeInput = numInput(S.cssSize, 1, 64, (v) => set({ cssSize: v }), 'Pixel size in CSS pixels');
  const rowCssSize = row('Pixel size', h('span', { class: 'ex-inline' }, cssSizeInput, h('span', { class: 'ex-unit' }, 'px')));
  const thrOut = h('output', { class: 'range-out' }, String(S.monoThreshold));
  const thrRange = h('input', { type: 'range', class: 'range ex-range', min: 0, max: 255, step: 1, value: S.monoThreshold, 'aria-label': 'Brightness threshold' });
  thrRange.addEventListener('input', () => { thrOut.textContent = thrRange.value; set({ monoThreshold: Number(thrRange.value) }); });
  const invSw = switchEl(S.monoInvert, 'Invert (dark pixels on)', (v) => set({ monoInvert: v }));
  const rowThr = row('Threshold', thrRange, thrOut);
  const rowInv = row('', invSw.el);
  const codeArea = h('textarea', { class: 'input ex-code', readonly: true, rows: 10, spellcheck: 'false', wrap: 'off', 'aria-label': 'Generated code' });
  const secCode = sec('Code', row('Format', fmtSel), rowCssSize, rowThr, rowInv, codeArea);

  // filename
  const fileInput = h('input', { class: 'input ex-filename', value: filename, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'File name' });
  const extLabel = h('span', { class: 'ex-ext' }, '.png');
  fileInput.addEventListener('input', () => { filename = sanitizeFilename(fileInput.value, sanitizeFilename(state.doc.name)); scheduleEstimate(); });
  fileInput.addEventListener('change', () => { fileInput.value = filename; });
  const rowFile = row('File name', h('div', { class: 'ex-file' }, fileInput, extLabel));

  const secCommon = sec(null, rowScale, rowFrames, rowLayers, rowBg, rowTrim, rowGrid);

  // preview
  const stageEl = h('div', { class: 'ex-stage' });
  const counter = h('span', { class: 'ex-count' }, '');
  const playBtn = h('button', { class: 'icon-btn sm ex-play', type: 'button', 'aria-label': 'Pause preview', html: IC.pause });
  playBtn.addEventListener('click', () => {
    anim.playing = !anim.playing;
    playBtn.innerHTML = anim.playing ? IC.pause : IC.play;
    playBtn.setAttribute('aria-label', anim.playing ? 'Pause preview' : 'Play preview');
    clearTimeout(anim.timer);
    if (anim.playing) scheduleAnim();
  });
  const badge = h('div', { class: 'ex-badge', hidden: true }, playBtn, counter);
  const previewEl = h('div', { class: 'ex-preview' }, stageEl, badge);
  const infoEl = h('div', { class: 'ex-info', 'aria-live': 'polite' });
  const notesEl = h('div', { class: 'ex-notes' });

  const root = h('div', { class: 'ex-root' },
    h('div', { class: 'ex-left' }, previewEl, infoEl, notesEl),
    h('div', { class: 'ex-right' }, tabs.el, secCommon, secSheet, secGif, secSvg, secCode, h('section', { class: 'ex-sec' }, rowFile)));

  const api = openDialog({
    title: 'Export', width: '780px', className: 'ex-dlg', content: root,
    buttons: [{ label: 'Save', primary: true, onClick: () => { doSave(); return false; } }],
    onClose: cleanup,
  });
  const foot = api.el.querySelector('.dlg-foot');
  const saveBtn = foot.querySelector('.btn-primary');
  const copyBtn = h('button', { class: 'btn ex-copy', type: 'button' });
  copyBtn.addEventListener('click', doCopy);
  foot.classList.add('ex-foot');
  foot.prepend(copyBtn);

  // ---------------- behaviour ----------------
  function setTab(v) {
    if (!TAB_IDS.includes(v)) return;
    S.tab = v; tabs.set(v);
    framesSeg.set(S.frames[v] || 'current');
    changed();
  }

  function changed() {
    if (closed) return;
    persistSettings();
    sync();
    renderPreview();
    scheduleEstimate();
  }

  function sync() {
    const tab = S.tab, doc = state.doc, nFrames = doc.frames.length;
    const vis = VISIBILITY[tab];
    rowScale.hidden = !vis.scale; rowFrames.hidden = false; rowLayers.hidden = !vis.layers;
    rowBg.hidden = !vis.bg; rowTrim.hidden = !vis.trim; rowGrid.hidden = !vis.grid;
    framesSeg.el.hidden = !vis.frames; framesFixed.hidden = !!vis.frames;
    framesFixed.textContent = tab === 'sheet' ? `All ${plural(nFrames, 'frame')}` : `Current frame (${doc.frames.findIndex((f) => f.id === doc.activeFrame) + 1} of ${nFrames})`;
    framesSeg.el.children[1].textContent = `All (${nFrames})`;
    fitWrap.hidden = S.scale !== 'fit';
    bgColor.el.hidden = S.bg !== 'custom';
    gridMore.hidden = !S.grid;
    secSheet.hidden = tab !== 'sheet'; secGif.hidden = tab !== 'gif'; secSvg.hidden = tab !== 'svg'; secCode.hidden = tab !== 'code';
    colsWrap.hidden = S.sheetLayout !== 'grid';
    const style = S.svgShape === 'view' ? (state.view.cellStyle || 'square') : S.svgShape;
    shapeSel.options[0].textContent = `Match canvas (${SHAPE_NAMES[state.view.cellStyle] || 'Squares'})`;
    rowMerge.hidden = !(style === 'square' || style === 'stitch');
    rowCssSize.hidden = S.codeFormat !== 'css';
    rowThr.hidden = rowInv.hidden = S.codeFormat !== 'c1bit';
    // buttons + extension
    const multi = (S.frames[tab] === 'all') && nFrames > 1;
    let ext = '.png', save = 'Save PNG', copy = 'Copy image';
    if (tab === 'png') { if (multi) { ext = '.zip'; save = 'Save ZIP'; } }
    else if (tab === 'sheet') { save = S.sheetJson ? 'Save PNG + JSON' : 'Save PNG'; }
    else if (tab === 'gif') { ext = '.gif'; save = 'Save GIF'; copy = null; }
    else if (tab === 'svg') { ext = '.svg'; save = 'Save SVG'; copy = 'Copy SVG code'; }
    else { ext = S.codeFormat === 'json' ? '.json' : '.txt'; save = `Save ${ext}`; copy = 'Copy code'; }
    extLabel.textContent = ext;
    setBtn(saveBtn, IC.save, busy ? 'Saving…' : save);
    copyBtn.hidden = !copy;
    if (copy) setBtn(copyBtn, IC.copy, copy);
    saveBtn.disabled = busy; copyBtn.disabled = busy;
  }
  function setBtn(btn, icon, label) {
    btn.replaceChildren(h('span', { class: 'ex-btn-ico', html: icon }), document.createTextNode(label));
  }

  // ---- preview ----
  function stopAnim() { clearTimeout(anim.timer); anim.frames = []; anim.durations = []; anim.idx = 0; }
  function scheduleAnim() {
    clearTimeout(anim.timer);
    if (!anim.playing || anim.frames.length < 2 || closed) return;
    anim.timer = setTimeout(() => {
      anim.idx = (anim.idx + 1) % anim.frames.length;
      showFrame(anim.idx);
      scheduleAnim();
    }, Math.max(20, anim.durations[anim.idx] || 100));
  }
  function showFrame(i) {
    const c = anim.frames[i];
    if (!c || !media) return;
    const g = media.el.getContext('2d');
    g.clearRect(0, 0, media.el.width, media.el.height);
    g.drawImage(c, 0, 0);
    counter.textContent = `${i + 1} / ${anim.frames.length}`;
  }
  function setMedia(el, w, hh, vector = false) {
    stageEl.replaceChildren(el);
    media = { el, w, h: hh, vector };
    fit();
  }
  function fit() {
    if (!media) return;
    const bw = previewEl.clientWidth - 24, bh = previewEl.clientHeight - 24;
    if (bw <= 0 || bh <= 0) return;
    let f = Math.min(bw / media.w, bh / media.h);
    if (f >= 1 && !media.vector) f = Math.floor(f);
    media.el.style.width = Math.max(1, Math.round(media.w * f)) + 'px';
    media.el.style.height = Math.max(1, Math.round(media.h * f)) + 'px';
  }
  function setSvgPreview(svg, w, hh) {
    if (svgUrl) URL.revokeObjectURL(svgUrl);
    svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = h('img', { class: 'ex-media ex-checker', alt: 'SVG preview', src: svgUrl, draggable: 'false' });
    setMedia(img, w, hh, true);
  }

  function renderPreview() {
    stopAnim();
    const tab = S.tab;
    let P;
    try { P = prepare(S, tab, { memo }); } catch (e) { console.warn('export preview failed', e); return; }
    const { data, s, bg } = P;
    const w = data.width, hh = data.height, n = data.frames.length;
    // scale hint
    scaleHint.textContent = S.scale === 'auto' || S.scale === 'fit' || s !== P.want ? `= ${s}×` : '';
    // info (dimensions now, size after the debounced encode)
    let dims;
    if (tab === 'sheet') {
      const L = layoutSpriteSheet(n, w * s, hh * s, sheetOptions(S));
      dims = `${L.width} × ${L.height} px · ${plural(n, 'frame')}`;
    } else if (tab === 'code') dims = `${w} × ${hh} cells · ${plural(n, 'frame')}`;
    else if (tab === 'svg') dims = `${w * s} × ${hh * s} px · vector`;
    else dims = `${w * s} × ${hh * s} px · ${plural(n, 'frame')}`;
    infoEl.dataset.dims = dims;
    infoEl.textContent = `${dims} · …`;
    setNotes(P.notes);

    // SVG: show the real output when it is reasonably small
    if (tab === 'svg' && w * hh <= 128 * 128) {
      const style = S.svgShape === 'view' ? (state.view.cellStyle || 'square') : S.svgShape;
      const svg = buildSvg(data.frames[0].pixels, w, hh, { style, cell: s, merge: S.svgMerge, background: bg, grid: P.gridSpec });
      setSvgPreview(svg, w * s, hh * s);
      badge.hidden = true;
      return;
    }
    const longest = Math.max(w, hh);
    let ps = tab === 'code' ? 1 : Math.max(1, Math.min(s, Math.floor(1024 / longest)));
    const grid = tab === 'svg' ? (P.gridSpec && ps >= GRID_MIN_SCALE ? P.gridSpec : null) : (P.rasterGrid && ps >= GRID_MIN_SCALE ? P.rasterGrid : null);
    const pix = (f) => {
      let px = applyBackground(f.pixels, bg);
      if (tab === 'gif') px = thresholdAlpha(px, S.gifAlpha);
      if (tab === 'code' && S.codeFormat === 'c1bit') px = monoPreview(px, S.monoThreshold, S.monoInvert);
      return px;
    };
    let canvases;
    if (tab === 'sheet') {
      const L1 = layoutSpriteSheet(n, w, hh, sheetOptions({ ...S, sheetPadding: 0, sheetSpacing: 0 }));
      ps = Math.max(1, Math.min(s, Math.floor(1400 / Math.max(L1.width, L1.height))));
      const k = ps / s;
      const sheet = buildSpriteSheet(data.frames, w, hh, {
        ...sheetOptions(S), padding: Math.round(S.sheetPadding * k), spacing: Math.round(S.sheetSpacing * k),
        scale: ps, background: bg, grid: P.rasterGrid && ps >= GRID_MIN_SCALE ? P.rasterGrid : null, name: 'preview',
      });
      canvases = [sheet.canvas];
    } else {
      const list = tab === 'svg' ? [data.frames[0]] : data.frames;
      canvases = list.map((f) => frameCanvas(pix(f), w, hh, ps, grid));
    }
    const view = h('canvas', { class: 'ex-media ex-checker', role: 'img', 'aria-label': 'Export preview' });
    view.width = canvases[0].width; view.height = canvases[0].height;
    anim.frames = canvases;
    anim.durations = tab === 'sheet' || tab === 'svg' ? [] : data.frames.map((f) => f.duration);
    const start = canvases.length > 1 ? Math.min(data.activeIndex, canvases.length - 1) : 0;
    anim.idx = start;
    setMedia(view, view.width, view.height);
    showFrame(start);
    badge.hidden = canvases.length < 2;
    scheduleAnim();
  }
  function setNotes(list) {
    notesEl.replaceChildren(...list.map((t) => h('div', { class: 'ex-note' }, t)));
  }

  // ---- estimate (debounced real encode; cached for Save / Copy) ----
  const signature = () => JSON.stringify([S, filename, docStamp, state.view.cellStyle]);
  function scheduleEstimate() {
    clearTimeout(estimateTimer);
    buildToken++;
    estimateTimer = setTimeout(runEstimate, 280);
  }
  async function runEstimate() {
    const sig = signature();
    if (cache?.sig === sig) { showResult(cache.out); return; }
    const token = ++buildToken;
    try {
      const out = await buildOutput({ ...S }, filename, () => closed || token !== buildToken, memo);
      if (closed || token !== buildToken) return;
      cache = { sig, out };
      showResult(out);
    } catch (e) {
      if (e === CANCELLED || closed) return;
      console.warn('export estimate failed', e);
      infoEl.textContent = `${infoEl.dataset.dims || ''} · could not encode`;
    }
  }
  function showResult(out) {
    infoEl.textContent = `${infoEl.dataset.dims || ''} · ~${formatBytes(out.size)}${out.shapes != null ? ` · ${plural(out.shapes, 'shape')}` : ''}`;
    setNotes(out.notes);
    if (out.tab === 'code') {
      const t = out.text || '';
      codeArea.value = t.length > CODE_PREVIEW_LIMIT ? t.slice(0, CODE_PREVIEW_LIMIT) + '\n… (preview truncated — Copy and Save include everything)\n' : t;
    }
    if (out.tab === 'svg' && out.svg && !(media?.vector)) setSvgPreview(out.svg, out.width, out.height);
  }
  async function getOutput() {
    const sig = signature();
    if (cache?.sig === sig) return cache.out;
    clearTimeout(estimateTimer);
    const token = ++buildToken;
    const out = await buildOutput({ ...S }, filename, () => closed, memo);
    if (token === buildToken) { cache = { sig, out }; showResult(out); }
    return out;
  }

  function setBusy(on) { busy = on; sync(); }

  async function doSave() {
    if (busy || closed) return false;
    setBusy(true);
    try {
      const out = await getOutput();
      for (const f of out.files) {
        const ok = await saveFile(f.name, f.data);
        if (!ok) return false;
      }
      persistSettings();
      api.close();
    } catch (e) {
      if (e !== CANCELLED) { console.warn('export failed', e); toast(`Export failed: ${e?.message || e}`, { type: 'error' }); }
    } finally {
      if (!closed) setBusy(false);
    }
    return false;
  }
  async function doCopy() {
    if (busy || closed) return;
    try {
      const out = await getOutput();
      if (!out.copy) return;
      if (out.copy.kind === 'image') await copyImage(out.copy.canvas);
      else await copyText(out.copy.text);
    } catch (e) {
      if (e !== CANCELLED) { console.warn('copy failed', e); toast('Copy failed', { type: 'error' }); }
    }
  }

  function scheduleRefresh() {
    docStamp++;
    memo.stamp = docStamp; memo.data = null; memo.key = null;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (!closed) { sync(); renderPreview(); scheduleEstimate(); } }, 120);
  }
  for (const ev of ['pixels:changed', 'doc:changed', 'frame:active', 'layer:active']) offs.push(bus.on(ev, scheduleRefresh));
  offs.push(bus.on('view:changed', (p) => { if (p && 'cellStyle' in p && S.tab === 'svg') scheduleRefresh(); }));

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
  ro?.observe(previewEl);

  function cleanup() {
    closed = true;
    clearTimeout(estimateTimer); clearTimeout(refreshTimer); stopAnim();
    ro?.disconnect();
    for (const off of offs) off();
    if (svgUrl) URL.revokeObjectURL(svgUrl);
    cache = null; media = null; memo.data = null; memo.doc = null;
    if (dlg === ctl) dlg = null;
  }

  const ctl = { el: api.el, close: () => api.close(), setTab, getOutput, save: doSave };
  sync();
  requestAnimationFrame(() => { if (!closed) { renderPreview(); scheduleEstimate(); } });
  return ctl;
}

const SCALE_OPTIONS = Array.from({ length: 32 }, (_, i) => i + 1);
const VISIBILITY = {
  png: { scale: 1, frames: 1, layers: 1, bg: 1, trim: 1, grid: 1 },
  sheet: { scale: 1, frames: 0, layers: 1, bg: 1, trim: 1, grid: 1 },
  gif: { scale: 1, frames: 1, layers: 1, bg: 1, trim: 1, grid: 1 },
  svg: { scale: 1, frames: 0, layers: 1, bg: 1, trim: 1, grid: 1 },
  code: { scale: 0, frames: 1, layers: 1, bg: 1, trim: 1, grid: 0 },
};
function monoPreview(px, thr, invert) {
  const on = rgba(232, 244, 255), off = rgba(10, 12, 18), out = new Uint32Array(px.length);
  for (let i = 0; i < px.length; i++) out[i] = monoBit(px[i], thr, invert) ? on : off;
  return out;
}

// ------------------------------------------------------------------------------------------
// init
// ------------------------------------------------------------------------------------------
export function init() {
  S = loadSettings();
  const hasDoc = () => !!state.doc;
  const cmds = [
    { id: 'file.exportDialog', label: 'Export…', shortcut: 'Mod+Shift+E', run: (arg) => openExportDialog(typeof arg === 'string' ? arg : undefined), keywords: 'export save download png gif svg sprite sheet code', order: 10 },
    { id: 'file.exportPng', label: 'Export PNG', run: () => quickExportPng(), keywords: 'save download image png quick', order: 20 },
    { id: 'file.exportGif', label: 'Export animated GIF…', run: () => openExportDialog('gif'), keywords: 'animation gif save download', order: 30 },
    { id: 'file.exportSheet', label: 'Export sprite sheet…', run: () => openExportDialog('sheet'), keywords: 'sprite sheet atlas strip json aseprite', order: 40 },
    { id: 'file.exportSvg', label: 'Export SVG…', run: () => openExportDialog('svg'), keywords: 'vector svg beads cross stitch', order: 50 },
    { id: 'file.copyImage', label: 'Copy as image', run: () => quickCopyImage(), keywords: 'clipboard copy png image', order: 70 },
  ];
  for (const c of cmds) {
    const { order, ...def } = c;
    registerCommand({ ...def, enabled: hasDoc });
    addMenuItem('file', { command: c.id, group: 'export', order });
  }
}
