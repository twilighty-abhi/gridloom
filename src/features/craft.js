// Craft & pattern tools
//  - Printable pattern charts (colour / symbols / both) with legend + craft-specific footer
//  - Materials & colour stats, "Replace rare colours"
//  - Grid & craft mode settings (pixel art, fuse beads, cross-stitch, knitting, LED matrix, mosaic)
//  - Seamless pattern helpers (offset by half, mirrors, kaleidoscope, pinwheel, tile fill)
//  - Craft-aware status hint (beads / stitches)
// Events emitted: 'craft:mode' {mode} after the craft mode changes.
import {
  state, bus, h, openDialog, toast, registerCommand, addMenuItem, runCommand,
  compositeFrame, pixelsToCanvas, drawThumb, saveFile, canvasToBlob, copyText,
  setView, markDirty, editCels, selectionAllows, paint, setPrimary, getCel,
  unpack, packedToHex, packedToCss, segmented, toggleField, selectField, rangeField,
} from '../core/index.js';

// ============================================================================
// Small utilities
// ============================================================================
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n) => Number(n).toLocaleString('en-US');
const plural = (n, word, many = word + 's') => (n === 1 ? word : many);
const isClear = (c) => (c >>> 24) === 0;
const FONT = '"Instrument Sans", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "DejaVu Sans Mono", monospace';

function slugName(name) {
  const s = String(name || '').trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s || 'pattern';
}

/** Colour composited over white paper -> {r,g,b}. */
function overWhite(c) {
  const { r, g, b, a } = unpack(c);
  if (a === 255) return { r, g, b };
  const t = a / 255;
  return { r: Math.round(r * t + 255 * (1 - t)), g: Math.round(g * t + 255 * (1 - t)), b: Math.round(b * t + 255 * (1 - t)) };
}
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
function relLum({ r, g, b }) { return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); }
/** Black or white ink, whichever has the higher WCAG contrast on colour c (on paper). */
function inkFor(c) {
  const L = relLum(overWhite(c));
  return (L + 0.05) / 0.05 >= 1.05 / (L + 0.05) ? '#000000' : '#ffffff';
}
const cssOnPaper = (c) => { const { r, g, b } = overWhite(c); return `rgb(${r},${g},${b})`; };

// ---- CIELAB for colour naming and "nearest colour" decisions ----
function rgbToLab(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const X = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const Y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const Z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
const labCache = new Map();
function labOf(c) {
  const k = c & 0xffffff;
  let v = labCache.get(k);
  if (!v) { const { r, g, b } = unpack(c); v = rgbToLab(r, g, b); if (labCache.size > 20000) labCache.clear(); labCache.set(k, v); }
  return v;
}
function labDist(a, b) {
  const A = labOf(a), B = labOf(b);
  const da = (((a >>> 24) & 255) - ((b >>> 24) & 255)) / 2.55;
  return Math.sqrt((A[0] - B[0]) ** 2 + (A[1] - B[1]) ** 2 + (A[2] - B[2]) ** 2 + 0.25 * da * da);
}

// ============================================================================
// Named colours (~70 common names) for legends
// ============================================================================
const NAMED_COLORS = [
  ['Black', '#000000'], ['Charcoal', '#36393f'], ['Dark grey', '#5a5a5a'], ['Grey', '#8c8c8c'], ['Silver', '#bdbdbd'],
  ['Light grey', '#dedede'], ['White', '#ffffff'], ['Ivory', '#fff8e7'], ['Cream', '#f3e5c0'], ['Beige', '#e3d3b0'],
  ['Sand', '#d4b97c'], ['Tan', '#c19a6b'], ['Khaki', '#a89f68'], ['Taupe', '#85776a'], ['Light brown', '#a0673a'],
  ['Brown', '#6f4222'], ['Dark brown', '#3e2512'], ['Rust', '#a8441c'], ['Maroon', '#6b0f1a'], ['Burgundy', '#8c1c3a'],
  ['Dark red', '#9e1b1b'], ['Red', '#e02424'], ['Vermilion', '#ff4f2e'], ['Brick red', '#b4473a'], ['Terracotta', '#d0704f'], ['Coral', '#ff7b5c'],
  ['Salmon', '#f79a87'], ['Peach', '#ffcaa6'], ['Light pink', '#ffd1dc'], ['Pink', '#ff9ec0'], ['Hot pink', '#ff4f9a'],
  ['Magenta', '#e020c0'], ['Mauve', '#b784a7'], ['Dusty rose', '#c98b8b'], ['Orange', '#ff8a1f'], ['Dark orange', '#e0600f'],
  ['Apricot', '#fbb06e'], ['Amber', '#ffbb22'], ['Gold', '#e8b923'], ['Mustard', '#c9a227'], ['Yellow', '#ffe81f'],
  ['Lemon', '#fff47a'], ['Pale yellow', '#fff6b8'], ['Lime', '#a6e22e'], ['Chartreuse', '#7fd61e'], ['Light green', '#9ee493'],
  ['Mint', '#b4f0c8'], ['Green', '#2eae4f'], ['Emerald', '#12a372'], ['Forest green', '#22783a'], ['Dark green', '#0f4d25'],
  ['Olive', '#7d7a28'], ['Moss green', '#6f8a3c'], ['Sage', '#9db08a'], ['Teal', '#0f7c80'], ['Turquoise', '#36d1c4'],
  ['Aqua', '#6ff0f0'], ['Pale blue', '#cdeefc'], ['Sky blue', '#7cc8f0'], ['Light blue', '#a9cdf0'], ['Cornflower', '#6b8fe8'],
  ['Azure', '#3a9ff0'], ['Blue', '#2a5ad8'], ['Royal blue', '#2c3fc0'], ['Denim', '#3b5e8c'], ['Steel blue', '#4a7aa8'], ['Navy', '#1a2560'],
  ['Midnight blue', '#141838'], ['Indigo', '#3f1f7a'], ['Purple', '#7a2f9e'], ['Violet', '#9b5cf0'], ['Lavender', '#c4b0f0'],
  ['Lilac', '#d6a8e0'], ['Plum', '#6e2d5f'],
].map(([name, hex]) => {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return { name, hex, lab: rgbToLab(r, g, b) };
});
const nameCache = new Map();
/** Nearest common colour name for a packed colour. */
export function colorName(c) {
  const k = c & 0xffffff;
  let n = nameCache.get(k);
  if (n) return n;
  const L = labOf(c);
  let best = NAMED_COLORS[0], bd = Infinity;
  for (const e of NAMED_COLORS) {
    // weight lightness a bit less so dark/light variants of a hue keep their hue name
    const d = 0.8 * (L[0] - e.lab[0]) ** 2 + (L[1] - e.lab[1]) ** 2 + (L[2] - e.lab[2]) ** 2;
    if (d < bd) { bd = d; best = e; }
  }
  nameCache.set(k, best.name);
  return best.name;
}
export { NAMED_COLORS };

// ============================================================================
// Symbols
// ============================================================================
const SHAPE_SYMBOLS = ['●', '▲', '■', '◆', '★', '✚', '✖', '○', '△', '□', '◇', '☆', '♥', '♣', '♠', '◐'];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
/** Symbol order: 16 geometric shapes, then A–Z, 0–9, then lowercase (no l/o), then letter pairs. */
export const SYMBOLS = [...SHAPE_SYMBOLS, ...LETTERS, ...'0123456789'.split(''), ...'abcdefghijkmnpqrstuvwxyz'.split('')];
export function symbolText(i) {
  if (i < SYMBOLS.length) return SYMBOLS[i];
  const j = i - SYMBOLS.length;
  if (j < 676) return LETTERS[Math.floor(j / 26)] + LETTERS[j % 26];
  return String(i + 1);
}

function pathTriangle(g, cx, cy, r) {
  g.moveTo(cx, cy - r * 0.92); g.lineTo(cx + r * 0.98, cy + r * 0.74); g.lineTo(cx - r * 0.98, cy + r * 0.74); g.closePath();
}
function pathDiamond(g, cx, cy, r) {
  g.moveTo(cx, cy - r); g.lineTo(cx + r * 0.8, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r * 0.8, cy); g.closePath();
}
function pathStar(g, cx, cy, R, ri) {
  cy += R * 0.06;
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? ri : R;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    k ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
}
function pathHeart(g, cx, cy, r) {
  g.moveTo(cx, cy + r * 0.86);
  g.bezierCurveTo(cx - r * 0.2, cy + r * 0.62, cx - r * 0.98, cy + r * 0.18, cx - r * 0.98, cy - r * 0.3);
  g.bezierCurveTo(cx - r * 0.98, cy - r * 0.82, cx - r * 0.3, cy - r * 0.98, cx, cy - r * 0.48);
  g.bezierCurveTo(cx + r * 0.3, cy - r * 0.98, cx + r * 0.98, cy - r * 0.82, cx + r * 0.98, cy - r * 0.3);
  g.bezierCurveTo(cx + r * 0.98, cy + r * 0.18, cx + r * 0.2, cy + r * 0.62, cx, cy + r * 0.86);
  g.closePath();
}
function fillStem(g, cx, cy, r) {
  g.beginPath(); g.moveTo(cx, cy + r * 0.05); g.lineTo(cx + r * 0.32, cy + r * 0.95); g.lineTo(cx - r * 0.32, cy + r * 0.95); g.closePath(); g.fill();
}

/** Draw symbol #i centred at (cx, cy) inside a box of `size` px, in colour `ink`. */
export function drawSymbol(g, i, cx, cy, size, ink = '#000') {
  const r = size / 2;
  g.save();
  g.fillStyle = ink; g.strokeStyle = ink;
  g.lineWidth = Math.max(1.2, size * 0.12);
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.beginPath();
  const lw = g.lineWidth / 2;
  switch (i) {
    case 0: g.arc(cx, cy, r * 0.8, 0, Math.PI * 2); g.fill(); break;
    case 1: pathTriangle(g, cx, cy, r); g.fill(); break;
    case 2: g.rect(cx - r * 0.72, cy - r * 0.72, r * 1.44, r * 1.44); g.fill(); break;
    case 3: pathDiamond(g, cx, cy, r); g.fill(); break;
    case 4: pathStar(g, cx, cy, r, r * 0.42); g.fill(); break;
    case 5: case 6: {
      const t = r * 0.44, L = r * (i === 5 ? 0.92 : 1.02);
      g.translate(cx, cy); if (i === 6) g.rotate(Math.PI / 4);
      g.fillRect(-t / 2, -L, t, 2 * L); g.fillRect(-L, -t / 2, 2 * L, t);
      break;
    }
    case 7: g.arc(cx, cy, r * 0.8 - lw, 0, Math.PI * 2); g.stroke(); break;
    case 8: pathTriangle(g, cx, cy + lw * 0.3, r - lw * 1.4); g.stroke(); break;
    case 9: g.rect(cx - r * 0.72 + lw, cy - r * 0.72 + lw, r * 1.44 - 2 * lw, r * 1.44 - 2 * lw); g.stroke(); break;
    case 10: pathDiamond(g, cx, cy, r - lw * 1.2); g.stroke(); break;
    case 11: pathStar(g, cx, cy, r - lw * 1.2, (r - lw) * 0.44); g.stroke(); break;
    case 12: pathHeart(g, cx, cy, r); g.fill(); break;
    case 13: {
      const cr = r * 0.34;
      for (const [dx, dy] of [[0, -0.44], [-0.44, 0.08], [0.44, 0.08]]) {
        g.beginPath(); g.arc(cx + dx * r, cy + dy * r, cr, 0, Math.PI * 2); g.fill();
      }
      fillStem(g, cx, cy, r);
      break;
    }
    case 14: {
      g.save(); g.translate(cx, cy - r * 0.12); g.scale(0.92, -0.92);
      g.beginPath(); pathHeart(g, 0, 0, r); g.fill(); g.restore();
      fillStem(g, cx, cy, r);
      break;
    }
    case 15: {
      const rr = r * 0.8 - lw;
      g.arc(cx, cy, rr, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(cx, cy, rr, Math.PI / 2, Math.PI * 1.5); g.closePath(); g.fill();
      break;
    }
    default: {
      const label = symbolText(i);
      const fs = size * (label.length === 1 ? 0.8 : label.length === 2 ? 0.6 : 0.46);
      g.font = `700 ${fs.toFixed(1)}px ${FONT}`;
      g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      const m = g.measureText(label);
      const asc = m.actualBoundingBoxAscent || fs * 0.72, desc = m.actualBoundingBoxDescent || 0;
      g.fillText(label, cx, cy + (asc - desc) / 2, size);
    }
  }
  g.restore();
}

const spriteCache = new Map();
function symbolSprite(i, ink, S) {
  const key = i + '|' + ink + '|' + S;
  let c = spriteCache.get(key);
  if (c) return c;
  if (spriteCache.size > 600) spriteCache.clear();
  c = document.createElement('canvas');
  c.width = c.height = S;
  drawSymbol(c.getContext('2d'), i, S / 2, S / 2, S * 0.74, ink);
  spriteCache.set(key, c);
  return c;
}

/** A small DOM canvas showing a symbol (for tables). */
function symbolChip(i, { fill = '#ffffff', ink = '#000000', size = 22 } = {}) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const c = h('canvas', { class: 'cr-sym', width: Math.round(size * dpr), height: Math.round(size * dpr), style: { width: size + 'px', height: size + 'px' }, 'aria-label': `Symbol ${symbolText(i)}`, role: 'img' });
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  g.fillStyle = fill; g.fillRect(0, 0, size, size);
  drawSymbol(g, i, size / 2, size / 2, size * 0.72, ink);
  return c;
}

// ============================================================================
// Colour statistics
// ============================================================================
/**
 * colorStats({ pixels, width, height, palette }) — defaults to the composited active frame of the current doc.
 * Returns { width, height, cells, filled, transparent,
 *           colors: [{ color, hex, name, count, pct, symbol, symbolIndex, rgb }]  (sorted by count desc),
 *           unused: [{ color, hex, name }]  (palette colours not used) }
 */
export function colorStats(opts = {}) {
  const doc = state.doc;
  const width = opts.width ?? doc.width, height = opts.height ?? doc.height;
  const pixels = opts.pixels ?? compositeFrame(doc.activeFrame);
  const palette = opts.palette ?? doc?.palette ?? [];
  const counts = new Map();
  let filled = 0;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const c = pixels[i];
    if (isClear(c)) continue;
    filled++;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const colors = [...counts].map(([color, count]) => ({ color: color >>> 0, count }));
  colors.sort((a, b) => b.count - a.count); // stable: ties keep first-seen order
  colors.forEach((e, i) => {
    e.hex = packedToHex(e.color);
    e.name = colorName(e.color);
    e.pct = filled ? (e.count / filled) * 100 : 0;
    e.symbolIndex = i;
    e.symbol = symbolText(i);
    e.rgb = unpack(e.color);
  });
  const seen = new Set();
  const unused = [];
  for (const p of palette) {
    const c = p >>> 0;
    if (isClear(c) || counts.has(c) || seen.has(c)) continue;
    seen.add(c);
    unused.push({ color: c, hex: packedToHex(c), name: colorName(c) });
  }
  return { width, height, cells: n, filled, transparent: n - filled, colors, unused };
}

const pctText = (p) => (p > 0 && p < 0.1 ? '<0.1%' : p.toFixed(1) + '%');

/** Legend as CSV text (Symbol, Hex, R, G, B, Alpha, Name, Cells, Percent). */
export function legendCSV(stats = colorStats()) {
  const cell = (v) => { const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [['Symbol', 'Hex', 'R', 'G', 'B', 'Alpha', 'Name', 'Cells', 'Percent']];
  for (const c of stats.colors) rows.push([c.symbol, c.hex.toUpperCase(), c.rgb.r, c.rgb.g, c.rgb.b, c.rgb.a, c.name, c.count, c.pct.toFixed(2)]);
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Which colours would "Replace rare colours" merge, and into what. */
export function planRareMerge(stats, threshold) {
  threshold = Math.max(1, threshold | 0);
  let keep = stats.colors.filter((c) => c.count >= threshold);
  if (!keep.length && stats.colors.length) keep = [stats.colors[0]];
  const keepSet = new Set(keep.map((c) => c.color));
  const map = new Map();
  let cells = 0;
  for (const c of stats.colors) {
    if (keepSet.has(c.color)) continue;
    let best = keep[0], bd = Infinity;
    for (const k of keep) { const d = labDist(c.color, k.color); if (d < bd) { bd = d; best = k; } }
    map.set(c.color, best.color);
    cells += c.count;
  }
  return { map, colors: map.size, cells, threshold };
}

// ============================================================================
// Craft modes
// ============================================================================
export const CRAFT_MODES = {
  pixel: { label: 'Pixel art', cellStyle: 'square', majorEvery: 8, desc: 'Square pixels · major every 8' },
  beads: { label: 'Fuse beads', cellStyle: 'bead', majorEvery: 29, desc: 'Beads · 29 × 29 pegboards' },
  stitch: { label: 'Cross-stitch', cellStyle: 'stitch', majorEvery: 10, desc: 'Stitches · bold every 10' },
  knit: { label: 'Knitting', cellStyle: 'rounded', majorEvery: 10, desc: 'Stitches · rows from bottom' },
  led: { label: 'LED matrix', cellStyle: 'round', majorEvery: 8, desc: 'Round LEDs · 8 × 8 modules' },
  mosaic: { label: 'Mosaic tiles', cellStyle: 'rounded', majorEvery: 0, desc: 'Tiles with grout · no major' },
};
const MODE_KEYS = Object.keys(CRAFT_MODES);
const CELL_STYLES = [
  { value: 'square', label: 'Square' }, { value: 'rounded', label: 'Rounded' }, { value: 'round', label: 'Round (dots)' },
  { value: 'bead', label: 'Bead (ring)' }, { value: 'stitch', label: 'Cross-stitch (X)' },
];

export function getCraftMode() {
  const m = state.doc?.meta?.craft?.mode;
  return CRAFT_MODES[m] ? m : 'pixel';
}
function craftMeta() {
  const d = state.doc;
  if (!d.meta || typeof d.meta !== 'object') d.meta = {};
  if (!d.meta.craft || typeof d.meta.craft !== 'object') d.meta.craft = {};
  return d.meta.craft;
}
let lastAppliedMode = 'pixel';

/** Switch craft mode: applies the mode's view preset and stores it in doc.meta.craft. */
export function applyCraftMode(mode) {
  const p = CRAFT_MODES[mode];
  if (!p || !state.doc) return false;
  craftMeta().mode = mode;
  lastAppliedMode = mode;
  setView({ cellStyle: p.cellStyle, majorEvery: p.majorEvery, showMajor: p.majorEvery > 0 });
  markDirty(true);
  bus.emit('craft:mode', { mode });
  scheduleStatus();
  return true;
}

function onDocNew() {
  const c = state.doc?.meta?.craft;
  const mode = getCraftMode();
  const valid = (s) => CELL_STYLES.some((o) => o.value === s);
  if (c && (valid(c.cellStyle) || Number.isFinite(c.majorEvery))) {
    const patch = {};
    if (valid(c.cellStyle)) patch.cellStyle = c.cellStyle;
    if (Number.isFinite(c.majorEvery)) { patch.majorEvery = clamp(Math.round(c.majorEvery), 0, 64); patch.showMajor = patch.majorEvery > 0; }
    setView(patch);
  } else if (mode !== lastAppliedMode && !state.doc?.meta?.view) {
    // (a doc with meta.view — New dialog presets, saved projects — already got its view from the loader)
    const p = CRAFT_MODES[mode];
    setView({ cellStyle: p.cellStyle, majorEvery: p.majorEvery, showMajor: p.majorEvery > 0 });
  }
  lastAppliedMode = mode;
  scheduleStatus();
}

// Keep the doc's stored view settings in sync so reopening a project restores them.
function onViewChanged(patch) {
  if (!patch || !state.doc?.meta?.craft) return;
  if ('cellStyle' in patch || 'majorEvery' in patch) {
    const m = state.doc.meta.craft;
    m.cellStyle = state.view.cellStyle;
    m.majorEvery = state.view.majorEvery;
  }
}

// ============================================================================
// Pattern operations (pure; operate in place on a cel of doc width W)
// ============================================================================
const all = () => true;
/** Shift by (dx, dy) with wrap-around. */
function opOffset(cel, W, H, dx, dy) {
  const src = cel.slice();
  dx = ((dx % W) + W) % W; dy = ((dy % H) + H) % H;
  for (let y = 0; y < H; y++) {
    const ty = (y + dy) % H;
    for (let x = 0; x < W; x++) cel[ty * W + ((x + dx) % W)] = src[y * W + x];
  }
}
/** Copy the left half of region R mirrored onto its right half. */
function opMirrorH(cel, W, R, allow = all) {
  const half = R.w >> 1;
  for (let y = R.y; y < R.y + R.h; y++) for (let i = 0; i < half; i++) {
    const tx = R.x + R.w - 1 - i;
    if (allow(tx, y)) cel[y * W + tx] = cel[y * W + R.x + i];
  }
}
/** Copy the top half of region R mirrored onto its bottom half. */
function opMirrorV(cel, W, R, allow = all) {
  const half = R.h >> 1;
  for (let i = 0; i < half; i++) {
    const sy = R.y + i, ty = R.y + R.h - 1 - i;
    for (let x = R.x; x < R.x + R.w; x++) if (allow(x, ty)) cel[ty * W + x] = cel[sy * W + x];
  }
}
/** Top-left quadrant of R reflected into all four quadrants. */
function opMirror4(cel, W, R, allow = all) {
  for (let y = 0; y < R.h; y++) {
    const fy = Math.min(y, R.h - 1 - y);
    for (let x = 0; x < R.w; x++) {
      const fx = Math.min(x, R.w - 1 - x);
      if (fx === x && fy === y) continue;
      if (allow(R.x + x, R.y + y)) cel[(R.y + y) * W + R.x + x] = cel[(R.y + fy) * W + R.x + fx];
    }
  }
}
/** Top-left quadrant of a square region rotated 90/180/270° into the other quadrants (4-fold symmetry). */
function opRotate4(cel, W, R, allow = all) {
  const n = R.w;
  const put = (x, y, v) => { if (allow(R.x + x, R.y + y)) cel[(R.y + y) * W + R.x + x] = v; };
  for (let y = 0; y < n >> 1; y++) for (let x = 0; x < (n + 1) >> 1; x++) {
    const v = cel[(R.y + y) * W + R.x + x];
    put(n - 1 - y, x, v);          // 90° CW
    put(n - 1 - x, n - 1 - y, v);  // 180°
    put(y, n - 1 - x, v);          // 270°
  }
}
/** Repeat the block T={x,y,w,h} across the whole cel. layout: 'grid' | 'brick' (rows offset by half) | 'halfdrop'. */
function opTile(cel, W, H, T, layout = 'grid') {
  const src = cel.slice();
  const mod = (a, m) => ((a % m) + m) % m;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let rx = x - T.x, ry = y - T.y;
    if (layout === 'brick') { const row = Math.floor(ry / T.h); if (mod(row, 2)) rx -= T.w >> 1; }
    else if (layout === 'halfdrop') { const col = Math.floor(rx / T.w); if (mod(col, 2)) ry -= T.h >> 1; }
    cel[y * W + x] = src[(T.y + mod(ry, T.h)) * W + T.x + mod(rx, T.w)];
  }
}
export const patternOps = { offset: opOffset, mirrorH: opMirrorH, mirrorV: opMirrorV, mirror4: opMirror4, rotate4: opRotate4, tile: opTile };

/** Region the mirror ops work on: the selection's bounds (clipped) or the whole canvas. */
function opRegion() {
  const d = state.doc, s = state.selection;
  const full = { x: 0, y: 0, w: d.width, h: d.height, sel: false };
  if (!s) return full;
  const x0 = Math.max(0, s.x), y0 = Math.max(0, s.y), x1 = Math.min(d.width, s.x + s.w), y1 = Math.min(d.height, s.y + s.h);
  if (x1 <= x0 || y1 <= y0) return full;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, sel: true };
}

function runCelOp(label, op, { square = false } = {}) {
  if (!paint.canEditActive()) return false;
  const R = opRegion();
  if (square && R.w !== R.h) { toast('Needs a square canvas or square selection', { type: 'warn' }); return false; }
  if (R.w < 2 && R.h < 2) return false;
  const W = state.doc.width;
  const allow = state.selection ? selectionAllows : all;
  const changed = editCels(label, 'cel', (cel) => op(cel, W, R, allow));
  if (!changed) toast('Already symmetric — nothing changed');
  return changed;
}

function offsetHalf() {
  const d = state.doc;
  if (!d.layers.some((l) => !l.locked)) { toast('All layers are locked', { type: 'warn' }); return false; }
  const m = craftMeta();
  const back = !!m.offsetActive;
  // floor then ceil so two runs always return to the start, even for odd sizes
  const dx = back ? Math.ceil(d.width / 2) : Math.floor(d.width / 2);
  const dy = back ? Math.ceil(d.height / 2) : Math.floor(d.height / 2);
  const W = d.width, H = d.height;
  const changed = editCels(back ? 'Offset back' : 'Offset by half', 'frame', (cel) => opOffset(cel, W, H, dx, dy));
  m.offsetActive = !back;
  toast(back ? 'Offset restored' : `Offset by ${dx} × ${dy} — check the seams, run again to restore`);
  return changed;
}

function tileFill(arg) {
  if (!paint.canEditActive()) return false;
  const d = state.doc;
  let T, layout = 'grid';
  if (arg && typeof arg === 'object') {
    T = { x: arg.x | 0, y: arg.y | 0, w: arg.w | 0, h: arg.h | 0 };
    if (['grid', 'brick', 'halfdrop'].includes(arg.layout)) layout = arg.layout;
  } else if (state.selection) {
    const R = opRegion();
    T = { x: R.x, y: R.y, w: R.w, h: R.h };
  } else { openTileDialog(); return false; }
  T.x = clamp(T.x, 0, d.width - 1); T.y = clamp(T.y, 0, d.height - 1);
  T.w = clamp(T.w, 1, d.width - T.x); T.h = clamp(T.h, 1, d.height - T.y);
  const W = d.width, H = d.height;
  const changed = editCels('Tile fill', 'cel', (cel) => opTile(cel, W, H, T, layout));
  if (!changed) toast('Tile fill: nothing changed');
  return changed;
}

let lastTile = null;
function openTileDialog() {
  const d = state.doc;
  const prev = lastTile || {};
  let w = clamp(prev.w ?? Math.min(8, d.width), 1, d.width), hh = clamp(prev.h ?? Math.min(8, d.height), 1, d.height);
  let layout = prev.layout || 'grid';
  const thumb = h('canvas', { class: 'cr-tile-thumb', 'aria-label': 'Tile fill preview', role: 'img' });
  const num = (value, max, set) => {
    const inp = h('input', { type: 'number', class: 'input', min: 1, max, value, style: { width: '72px' } });
    inp.addEventListener('input', () => { const v = Math.round(Number(inp.value)); if (v >= 1) { set(clamp(v, 1, max)); draw(); } });
    return inp;
  };
  const wIn = num(w, d.width, (v) => { w = v; });
  const hIn = num(hh, d.height, (v) => { hh = v; });
  const seg = segmented({
    ariaLabel: 'Repeat layout', value: layout, onChange: (v) => { layout = v; draw(); },
    choices: [{ value: 'grid', label: 'Grid', title: 'Straight grid repeat' }, { value: 'brick', label: 'Brick', title: 'Every other row shifted by half a tile' }, { value: 'halfdrop', label: 'Half-drop', title: 'Every other column dropped by half a tile' }],
  });
  function draw() {
    const cel = getCel().slice();
    opTile(cel, d.width, d.height, { x: 0, y: 0, w, h: hh }, layout);
    drawThumb(thumb, cel, d.width, d.height);
    // outline the source block
    const g = thumb.getContext('2d');
    const s = Math.min(thumb.width / d.width, thumb.height / d.height);
    const ox = (thumb.width - d.width * s) / 2, oy = (thumb.height - d.height * s) / 2;
    g.strokeStyle = '#ff5b37'; g.lineWidth = Math.max(1.5, s * 0.15);
    g.setLineDash([4, 3]);
    g.strokeRect(ox + 0.5, oy + 0.5, w * s - 1, hh * s - 1);
  }
  const content = h('div', { class: 'cr-tile' },
    h('p', { class: 'dlg-text small' }, 'Repeats the top-left block of the active layer across the whole layer. Tip: make a selection first to tile exactly that area.'),
    h('div', { class: 'cr-tile-row' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Block W'), wIn),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'H'), hIn)),
    h('div', { class: 'cr-tile-row' }, h('span', { class: 'field-label small' }, 'Layout'), seg.el),
    thumb);
  openDialog({
    title: 'Tile fill', width: '400px', content,
    buttons: [{ label: 'Cancel' }, {
      label: 'Tile', primary: true,
      onClick: () => { lastTile = { w, h: hh, layout }; tileFill({ x: 0, y: 0, w, h: hh, layout }); },
    }],
  });
  requestAnimationFrame(draw);
}

// ============================================================================
// Chart rendering (pure: returns a canvas)
// ============================================================================
function wrapText(g, text, maxW) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (g.measureText(t).width <= maxW || !cur) cur = t;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}
function fitText(g, text, maxW) {
  text = String(text);
  if (g.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1; }
  return text.slice(0, lo) + '…';
}
const inch = (v) => v.toFixed(2);
const cm = (v) => v.toFixed(1);

function footerLines(mode, stats, W, H) {
  const n = stats.filled, k = stats.colors.length;
  const kc = `${k} ${plural(k, 'color')}`;
  switch (mode) {
    case 'beads': {
      const bx = Math.ceil(W / 29), by = Math.ceil(H / 29), nb = bx * by;
      return [
        ['Fuse beads', `Total beads: ${fmt(n)} in ${kc}`],
        ['Pegboards', `${bx} × ${by} = ${nb} large square ${plural(nb, 'pegboard')} (29 × 29 pegs)`],
        ['Finished size', `≈ ${cm(W * 0.5)} × ${cm(H * 0.5)} cm with 5 mm midi beads · ${cm(W * 0.26)} × ${cm(H * 0.26)} cm with 2.6 mm mini beads`],
      ];
    }
    case 'stitch': {
      const sz = (ct) => `${inch(W / ct)} × ${inch(H / ct)} in (${cm((W / ct) * 2.54)} × ${cm((H / ct) * 2.54)} cm)`;
      return [
        ['Cross-stitch', `Total stitches: ${fmt(n)} in ${kc} · design ${W} × ${H} stitches`],
        ['14-count Aida', sz(14)],
        ['18-count Aida', sz(18)],
        ['Fabric', 'Add at least 3 in (7.5 cm) on every side for finishing and framing.'],
      ];
    }
    case 'knit':
      return [
        ['Knitting', `${fmt(H)} rows × ${fmt(W)} stitches · ${fmt(n)} charted stitches in ${kc}`],
        ['Reading', 'Row 1 is at the bottom. Read right-side rows from right to left, wrong-side rows from left to right.'],
      ];
    case 'led': {
      let mA = 0;
      for (const c of stats.colors) mA += c.count * ((c.rgb.r + c.rgb.g + c.rgb.b) / 255) * 20 * (c.rgb.a / 255);
      return [
        ['LED matrix', `${W} × ${H} = ${fmt(W * H)} LEDs · ${fmt(n)} lit in ${kc}`],
        ['Power', `≈ ${(mA / 1000).toFixed(2)} A for this frame at full brightness (20 mA per channel) · ${((W * H * 60) / 1000).toFixed(2)} A max all-white`],
      ];
    }
    case 'mosaic':
      return [
        ['Mosaic', `Tiles: ${fmt(n)} in ${kc} · grid ${W} × ${H}`],
        ['Finished size', `≈ ${cm((W * 23 - 3) / 10)} × ${cm((H * 23 - 3) / 10)} cm with 20 mm tiles and 3 mm grout`],
      ];
    default:
      return [['Pixel art', `${W} × ${H} px · ${fmt(n)} filled cells · ${kc}`]];
  }
}

/**
 * renderChart(opts) -> HTMLCanvasElement (printable pattern chart).
 * opts: { pixels, width, height (default: composited active frame), stats?, title (doc name),
 *         style: 'color' | 'symbols' | 'colorOnly', cellSize 12..40, majorEvery (0 = none, default 10),
 *         mode: craft mode key (default: doc's), numbers=true, legend=true, showTitle=true, footer=true }
 * The returned canvas has .chartInfo = { cellSize, requestedCellSize, reduced, colors, width, height }.
 */
export function renderChart(o = {}) {
  const doc = state.doc;
  const W = o.width ?? doc.width, H = o.height ?? doc.height;
  const px = o.pixels ?? compositeFrame(doc.activeFrame);
  const stats = o.stats ?? colorStats({ pixels: px, width: W, height: H, palette: [] });
  const style = ['color', 'symbols', 'colorOnly'].includes(o.style) ? o.style : 'color';
  const mode = CRAFT_MODES[o.mode] ? o.mode : getCraftMode();
  const knit = mode === 'knit';
  const title = String(o.title ?? doc?.name ?? 'Pattern') || 'Pattern';
  const showNumbers = o.numbers !== false, showLegend = o.legend !== false, showTitle = o.showTitle !== false, showFooter = o.footer !== false;
  const major = clamp(Math.round(Number(o.majorEvery ?? 10)) || 0, 0, 4096);
  const reqS = clamp(Math.round(Number(o.cellSize ?? 20)) || 20, 12, 40);
  let S = reqS;
  // Keep the bitmap within safe canvas limits for huge documents.
  const MAX_DIM = 12000, MAX_AREA = 40e6;
  while (S > 2 && (W * S + 240 > MAX_DIM || H * S + 600 > MAX_DIM || (W * S + 240) * (H * S + 600) > MAX_AREA)) S--;
  const u = clamp(S / 16, 0.9, 2);
  const symbolsOn = style !== 'colorOnly' && S >= 7;

  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');

  // ---------- measure ----------
  const M = Math.round(28 * u);
  const numFont = Math.round(clamp(S * 0.55, 10, 18));
  g.font = `600 ${numFont}px ${MONO}`;
  const numW = g.measureText(String(Math.max(W, H))).width;
  const gut = showNumbers ? Math.ceil(numW + numFont * 0.9) : Math.round(4 * u);
  const numH = showNumbers ? Math.round(numFont * 1.7) : Math.round(4 * u);
  // label step: every 5 or 10 (more when cells are tiny)
  let step = 5;
  for (const s of [5, 10, 20, 50, 100, 200]) { step = s; if (s * S >= Math.max(64, numW * 1.8)) break; }
  const gridW = W * S, gridH = H * S;
  const blockW = gridW + gut * 2;

  const titleSize = Math.round(24 * u), subSize = Math.round(13 * u);
  const titleH = showTitle ? Math.round(titleSize * 1.3 + subSize * 1.6 + 14 * u) : 0;

  // legend metrics
  const rowH = Math.round(Math.max(24 * u, 22));
  const box = rowH - Math.round(6 * u);
  const gap = Math.round(10 * u);
  const textSize = Math.round(12.5 * u), monoSize = Math.round(12 * u), headSize = Math.round(11 * u);
  const LEG_MAX = 600;
  const legendItems = stats.colors.slice(0, LEG_MAX);
  g.font = `500 ${textSize}px ${FONT}`;
  let nameW = g.measureText('Name').width;
  for (const c of legendItems) nameW = Math.max(nameW, g.measureText(c.name).width);
  nameW = Math.ceil(Math.min(nameW, 160 * u)) + 4;
  g.font = `500 ${monoSize}px ${MONO}`;
  const hexW = Math.ceil(g.measureText('#FFFFFFFF').width);
  const cntW = Math.ceil(Math.max(g.measureText(fmt(stats.filled)).width, g.measureText('Cells').width));
  const pctW = Math.ceil(g.measureText('100.0%').width);
  const symCol = style !== 'colorOnly';
  const HEAD = { sym: 'Sym', sw: 'Color', hex: 'Hex', name: 'Name', cnt: 'Cells', pct: '%' };
  g.font = `600 ${headSize}px ${FONT}`;
  const headW = (k) => Math.ceil(g.measureText(HEAD[k]).width);
  const legCols = [];
  let lx = 0;
  const addCol = (k, w) => { w = Math.max(w, headW(k)); legCols.push({ k, x: lx, w }); lx += w + gap; };
  if (symCol) addCol('sym', box);
  addCol('sw', box); addCol('hex', hexW); addCol('name', nameW); addCol('cnt', cntW); addCol('pct', pctW);
  const colW = lx - gap + Math.round(6 * u);
  const colGap = Math.round(28 * u);

  // Many colours: widen the page so the key can use several columns (≈24 rows each, up to 5 columns).
  const wantCols = showLegend ? clamp(Math.ceil(legendItems.length / 24), 1, 5) : 1;
  const contentW = Math.max(blockW, showLegend ? wantCols * colW + (wantCols - 1) * colGap : 0, Math.round(360 * u));
  let nCols = 1, nRows = 0, legendH = 0;
  const legHeadSize = Math.round(15 * u);
  if (showLegend) {
    nCols = clamp(Math.floor((contentW + colGap) / (colW + colGap)), 1, 6);
    nCols = Math.max(1, Math.min(nCols, Math.ceil(legendItems.length / 8) || 1));
    nRows = Math.ceil(legendItems.length / nCols);
    legendH = Math.round(legHeadSize * 1.8) + rowH /* header */ + Math.max(1, nRows) * rowH +
      (stats.colors.length > LEG_MAX ? rowH : 0);
  }
  const footSize = Math.round(12.5 * u);
  const footLineH = Math.round(footSize * 1.55);
  const foot = showFooter ? footerLines(mode, stats, W, H) : [];
  g.font = `700 ${footSize}px ${FONT}`;
  let labelW = 0;
  for (const [lab] of foot) labelW = Math.max(labelW, g.measureText(lab).width);
  labelW = Math.ceil(labelW + 12 * u);
  g.font = `400 ${footSize}px ${FONT}`;
  const footWrapped = foot.map(([lab, txt]) => [lab, wrapText(g, txt, Math.max(120, contentW - labelW))]);
  const footH = showFooter ? Math.round(14 * u) + footWrapped.reduce((s, [, ls]) => s + ls.length, 0) * footLineH : 0;
  const creditH = Math.round(22 * u);

  const CW = contentW + 2 * M;
  const sectionGap = Math.round(22 * u);
  const CH = M + titleH + numH + gridH + numH + (showLegend ? sectionGap + legendH : 0) + (showFooter ? sectionGap + footH : 0) + creditH + M;
  canvas.width = Math.ceil(CW);
  canvas.height = Math.ceil(CH);

  // ---------- draw ----------
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.textBaseline = 'alphabetic';
  let y = M;

  // title
  if (showTitle) {
    g.fillStyle = '#111111'; g.textAlign = 'left';
    g.font = `700 ${titleSize}px ${FONT}`;
    g.fillText(fitText(g, title, contentW), M, y + titleSize);
    const k = stats.colors.length;
    const dims = knit ? `${W} stitches × ${H} rows` : mode === 'beads' ? `${W} × ${H} beads` : mode === 'stitch' ? `${W} × ${H} stitches` : `${W} × ${H} cells`;
    const styleLabel = style === 'symbols' ? 'symbol chart' : style === 'colorOnly' ? 'color chart' : 'color & symbol chart';
    g.font = `500 ${subSize}px ${FONT}`; g.fillStyle = '#555555';
    g.fillText(fitText(g, `${CRAFT_MODES[mode].label} · ${dims} · ${k} ${plural(k, 'color')} · ${styleLabel}`, contentW), M, y + Math.round(titleSize * 1.3 + subSize * 1.2));
    y += titleH;
  }

  const gx = M + Math.round((contentW - blockW) / 2) + gut;
  const gy = y + numH;

  // cells
  if (style !== 'symbols') {
    g.imageSmoothingEnabled = false;
    g.drawImage(pixelsToCanvas(px, W, H, 1), gx, gy, gridW, gridH);
  }
  if (symbolsOn) {
    const sprites = new Map();
    for (const c of stats.colors) {
      const ink = style === 'symbols' ? '#000000' : inkFor(c.color);
      sprites.set(c.color, symbolSprite(c.symbolIndex, ink, S));
    }
    for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) {
      const c = px[yy * W + xx];
      if (isClear(c)) continue;
      const sp = sprites.get(c >>> 0);
      if (sp) g.drawImage(sp, gx + xx * S, gy + yy * S);
    }
  }

  // grid lines
  const thin = style === 'symbols' ? '#c6c6c6' : 'rgba(0,0,0,0.26)';
  const bold = style === 'symbols' ? '#3c3c3c' : '#111111';
  const bw = S >= 24 ? 3 : S >= 6 ? 2 : 1;
  if (S >= 5) {
    g.fillStyle = thin;
    for (let i = 1; i < W; i++) g.fillRect(gx + i * S, gy, 1, gridH);
    for (let j = 1; j < H; j++) g.fillRect(gx, gy + j * S, gridW, 1);
  }
  g.fillStyle = bold;
  const isMajorX = (i) => major > 0 && (knit ? (W - i) % major === 0 : i % major === 0);
  const isMajorY = (j) => major > 0 && (knit ? (H - j) % major === 0 : j % major === 0);
  for (let i = 1; i < W; i++) if (isMajorX(i)) g.fillRect(gx + i * S - (bw >> 1), gy, bw, gridH);
  for (let j = 1; j < H; j++) if (isMajorY(j)) g.fillRect(gx, gy + j * S - (bw >> 1), gridW, bw);
  const ob = Math.max(2, bw);
  g.fillRect(gx - ob, gy - ob, gridW + 2 * ob, ob);
  g.fillRect(gx - ob, gy + gridH, gridW + 2 * ob, ob);
  g.fillRect(gx - ob, gy, ob, gridH);
  g.fillRect(gx + gridW, gy, ob, gridH);

  // row / column numbers
  if (showNumbers) {
    g.font = `600 ${numFont}px ${MONO}`;
    g.fillStyle = '#444444';
    const labels = (n) => { const out = [1]; for (let k = step; k <= n; k += step) if (k !== 1) out.push(k); return out; };
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const topY = gy - ob - numH / 2, botY = gy + gridH + ob + numH / 2;
    for (const k of labels(W)) {
      const ci = knit ? W - k : k - 1;
      const cx = gx + ci * S + S / 2;
      g.fillText(String(k), cx, topY); g.fillText(String(k), cx, botY);
    }
    for (const k of labels(H)) {
      const ri = knit ? H - k : k - 1;
      const cy = gy + ri * S + S / 2;
      g.textAlign = 'right'; g.fillText(String(k), gx - ob - numFont * 0.45, cy);
      g.textAlign = 'left'; g.fillText(String(k), gx + gridW + ob + numFont * 0.45, cy);
    }
    g.textBaseline = 'alphabetic';
  }
  y = gy + gridH + numH;

  // legend
  if (showLegend) {
    y += sectionGap;
    g.textAlign = 'left';
    g.fillStyle = '#111111'; g.font = `700 ${legHeadSize}px ${FONT}`;
    g.fillText('Color key', M, y + legHeadSize);
    const kk = stats.colors.length;
    g.font = `500 ${Math.round(12 * u)}px ${FONT}`; g.fillStyle = '#666666'; g.textAlign = 'right';
    g.fillText(`${kk} ${plural(kk, 'color')} · ${fmt(stats.filled)} ${plural(stats.filled, 'cell')}`, M + contentW, y + legHeadSize);
    g.textAlign = 'left';
    y += Math.round(legHeadSize * 1.8);
    const lx0 = M;
    for (let col = 0; col < nCols; col++) {
      const x0 = lx0 + col * (colW + colGap);
      // header
      g.font = `600 ${headSize}px ${FONT}`; g.fillStyle = '#666666';
      for (const c of legCols) {
        const right = c.k === 'cnt' || c.k === 'pct';
        g.textAlign = right ? 'right' : c.k === 'sym' || c.k === 'sw' ? 'center' : 'left';
        const tx = right ? x0 + c.x + c.w : c.k === 'sym' || c.k === 'sw' ? x0 + c.x + c.w / 2 : x0 + c.x;
        g.fillText(HEAD[c.k], tx, y + rowH * 0.66);
      }
      g.fillStyle = '#9a9a9a'; g.fillRect(x0, y + rowH - 1, colW, 1);
      for (let r = 0; r < nRows; r++) {
        const idx = col * nRows + r;
        const e = legendItems[idx];
        if (!e) break;
        const ry = y + rowH * (r + 1);
        if (r % 2 === 1) { g.fillStyle = '#f3f3f1'; g.fillRect(x0, ry, colW, rowH); }
        const by = ry + Math.round((rowH - box) / 2);
        const midY = ry + rowH / 2;
        for (const c of legCols) {
          const cx = c.k === 'sym' || c.k === 'sw' ? x0 + c.x + Math.round((c.w - box) / 2) : x0 + c.x;
          if (c.k === 'sym') {
            g.fillStyle = style === 'symbols' ? '#ffffff' : cssOnPaper(e.color);
            g.fillRect(cx, by, box, box);
            g.strokeStyle = 'rgba(0,0,0,0.45)'; g.lineWidth = 1; g.strokeRect(cx + 0.5, by + 0.5, box - 1, box - 1);
            drawSymbol(g, e.symbolIndex, cx + box / 2, by + box / 2, box * 0.74, style === 'symbols' ? '#000000' : inkFor(e.color));
          } else if (c.k === 'sw') {
            g.fillStyle = cssOnPaper(e.color); g.fillRect(cx, by, box, box);
            g.strokeStyle = 'rgba(0,0,0,0.3)'; g.lineWidth = 1; g.strokeRect(cx + 0.5, by + 0.5, box - 1, box - 1);
          } else {
            g.textBaseline = 'middle';
            if (c.k === 'hex') { g.font = `500 ${monoSize}px ${MONO}`; g.fillStyle = '#222222'; g.textAlign = 'left'; g.fillText(e.hex.toUpperCase(), cx, midY); }
            else if (c.k === 'name') { g.font = `500 ${textSize}px ${FONT}`; g.fillStyle = '#111111'; g.textAlign = 'left'; g.fillText(fitText(g, e.name, c.w), cx, midY); }
            else if (c.k === 'cnt') { g.font = `500 ${monoSize}px ${MONO}`; g.fillStyle = '#111111'; g.textAlign = 'right'; g.fillText(fmt(e.count), cx + c.w, midY); }
            else if (c.k === 'pct') { g.font = `500 ${monoSize}px ${MONO}`; g.fillStyle = '#555555'; g.textAlign = 'right'; g.fillText(pctText(e.pct), cx + c.w, midY); }
            g.textBaseline = 'alphabetic';
          }
        }
      }
    }
    if (!legendItems.length) {
      g.font = `500 ${textSize}px ${FONT}`; g.fillStyle = '#777777'; g.textAlign = 'left';
      g.fillText('No colors yet — the frame is empty.', lx0, y + rowH * 1.66);
    }
    y += rowH + Math.max(1, nRows) * rowH;
    if (stats.colors.length > LEG_MAX) {
      g.font = `500 ${textSize}px ${FONT}`; g.fillStyle = '#a00000'; g.textAlign = 'left';
      g.fillText(`+ ${fmt(stats.colors.length - LEG_MAX)} more colors — see the CSV legend, or merge rare colors first.`, lx0, y + rowH * 0.66);
      y += rowH;
    }
  }

  // footer
  if (showFooter && footWrapped.length) {
    y += sectionGap;
    g.fillStyle = '#cfcfcf'; g.fillRect(M, y, contentW, 1);
    y += Math.round(14 * u);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    for (const [lab, lines] of footWrapped) {
      g.font = `700 ${footSize}px ${FONT}`; g.fillStyle = '#111111';
      g.fillText(lab, M, y + footSize);
      g.font = `400 ${footSize}px ${FONT}`; g.fillStyle = '#333333';
      for (const ln of lines) { g.fillText(ln, M + labelW, y + footSize); y += footLineH; }
    }
  }

  // credit
  g.font = `500 ${Math.round(11 * u)}px ${FONT}`; g.fillStyle = '#9a9a9a';
  g.textAlign = 'left';
  g.fillText('Made with Gridloom Studio', M, canvas.height - M);
  g.textAlign = 'right';
  g.fillText(new Date().toISOString().slice(0, 10), M + contentW, canvas.height - M);

  canvas.chartInfo = { cellSize: S, requestedCellSize: reqS, reduced: S < reqS, colors: stats.colors.length, width: canvas.width, height: canvas.height };
  return canvas;
}

// ============================================================================
// Chart dialog
// ============================================================================
const CHART_PREFS = 'gridloom:craft:chart';
const loadPrefs = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
const savePrefs = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

function openChartDialog() {
  const d = state.doc;
  const W = d.width, H = d.height;
  const pixels = compositeFrame(d.activeFrame);
  const stats = colorStats({ pixels, width: W, height: H, palette: d.palette });
  const p = loadPrefs(CHART_PREFS);
  const o = {
    style: ['color', 'symbols', 'colorOnly'].includes(p.style) ? p.style : 'color',
    cellSize: clamp(Number(p.cellSize) || 20, 12, 40),
    majorEvery: Number.isFinite(p.majorEvery) ? clamp(p.majorEvery, 0, 64) : 10,
    numbers: p.numbers !== false, legend: p.legend !== false, showTitle: p.showTitle !== false,
    mode: getCraftMode(), title: d.name || 'Untitled',
  };
  let chart = null, zoom = 'fit', raf = 0;

  const preview = h('div', { class: 'cr-preview', tabindex: '0', 'aria-label': 'Chart preview' });
  const zoomVal = h('span', { class: 'cr-zoom-val' });
  const info = h('div', { class: 'cr-info' });
  const warn = h('div', { class: 'cr-warn', hidden: true });

  const titleIn = h('input', { class: 'input', value: o.title, 'aria-label': 'Chart title' });
  titleIn.addEventListener('input', () => { o.title = titleIn.value; schedule(); });
  const styleSel = selectField({
    label: '', value: o.style, onChange: (v) => { o.style = v; schedule(); },
    options: [{ value: 'color', label: 'Color + symbols' }, { value: 'symbols', label: 'Symbols only (B&W, printer friendly)' }, { value: 'colorOnly', label: 'Color only' }],
  });
  const cellRange = rangeField({ label: 'Cell', min: 12, max: 40, step: 1, value: o.cellSize, unit: 'px', onInput: (v) => { o.cellSize = v; schedule(); } });
  const majorIn = h('input', { type: 'number', class: 'input', min: 0, max: 64, value: o.majorEvery, style: { width: '64px' }, 'aria-label': 'Bold line every N cells' });
  majorIn.addEventListener('input', () => { const v = Math.round(Number(majorIn.value)); if (Number.isFinite(v) && v >= 0) { o.majorEvery = clamp(v, 0, 64); schedule(); } });
  const modeSel = selectField({ label: '', value: o.mode, options: MODE_KEYS.map((k) => ({ value: k, label: CRAFT_MODES[k].label })), onChange: (v) => { o.mode = v; schedule(); } });
  const tNum = toggleField({ label: 'Row & column numbers', checked: o.numbers, onChange: (v) => { o.numbers = v; schedule(); } });
  const tLeg = toggleField({ label: 'Color key (legend)', checked: o.legend, onChange: (v) => { o.legend = v; schedule(); } });
  const tTitle = toggleField({ label: 'Title', checked: o.showTitle, onChange: (v) => { o.showTitle = v; schedule(); } });

  const group = (label, ...kids) => h('div', { class: 'cr-group' }, h('div', { class: 'cr-group-label' }, label), ...kids);
  const zoomBtn = (label, title, fn) => h('button', { class: 'btn btn-sm', title, 'aria-label': title, on: { click: fn } }, label);
  const curZoom = () => (zoom === 'fit' ? fitZoom() : zoom);
  const setZoom = (z) => { zoom = z === 'fit' ? 'fit' : clamp(z, 0.05, 4); applyZoom(); };

  const content = h('div', { class: 'cr-chart' },
    h('div', { class: 'cr-opts' },
      group('Title', titleIn),
      group('Style', styleSel.el),
      group('Cells', cellRange.el,
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Bold line every'), majorIn, h('span', { class: 'small muted' }, '0 = none'))),
      group('Craft (footer)', modeSel.el),
      group('Show', tNum.el, tLeg.el, tTitle.el)),
    h('div', { class: 'cr-pane' },
      h('div', { class: 'cr-zoombar' },
        zoomBtn('−', 'Zoom out', () => setZoom(curZoom() / 1.25)),
        zoomVal,
        zoomBtn('+', 'Zoom in', () => setZoom(curZoom() * 1.25)),
        zoomBtn('Fit', 'Fit to width', () => setZoom('fit')),
        zoomBtn('1:1', 'Actual size', () => setZoom(1)),
        h('span', { class: 'cr-spacer' }), info),
      preview, warn));

  function fitZoom() {
    if (!chart) return 1;
    const avail = Math.max(60, preview.clientWidth - 24);
    return clamp(avail / chart.width, 0.05, 1);
  }
  function applyZoom() {
    if (!chart) return;
    const z = curZoom();
    chart.style.width = Math.max(1, Math.round(chart.width * z)) + 'px';
    chart.style.height = Math.max(1, Math.round(chart.height * z)) + 'px';
    zoomVal.textContent = Math.round(z * 100) + '%';
  }
  function render() {
    raf = 0;
    chart = renderChart({ ...o, pixels, width: W, height: H, stats });
    chart.classList.add('cr-chart-canvas');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', `Pattern chart preview, ${chart.width} by ${chart.height} pixels`);
    preview.replaceChildren(chart);
    applyZoom();
    info.textContent = `${fmt(chart.width)} × ${fmt(chart.height)} px`;
    const msgs = [];
    if (!stats.filled) msgs.push('The current frame is empty.');
    if (chart.chartInfo.reduced) msgs.push(`Cells reduced to ${chart.chartInfo.cellSize}px to keep the image within size limits.`);
    if (stats.colors.length > 52 && o.style !== 'colorOnly') msgs.push(`${stats.colors.length} colors — symbols run past A–Z/0–9. Consider Image › Materials › Replace rare colors.`);
    warn.hidden = !msgs.length;
    warn.textContent = msgs.join(' ');
    savePrefs(CHART_PREFS, { style: o.style, cellSize: o.cellSize, majorEvery: o.majorEvery, numbers: o.numbers, legend: o.legend, showTitle: o.showTitle });
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(render); }

  preview.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    setZoom(curZoom() * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  }, { passive: false });
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (zoom === 'fit') applyZoom(); }) : null;

  const base = slugName(d.name);
  const dlg = openDialog({
    title: 'Export pattern chart', width: 'min(1120px, 96vw)', className: 'cr-dlg', content,
    onClose: () => { ro?.disconnect(); if (raf) cancelAnimationFrame(raf); },
    buttons: [
      { label: 'Copy legend CSV', onClick: () => { copyText(legendCSV(stats)); return false; } },
      { label: 'Save legend .csv', onClick: async () => { await saveFile(`${base}-legend.csv`, legendCSV(stats)); return false; } },
      {
        label: 'Save PNG', primary: true,
        onClick: async () => {
          if (raf) { cancelAnimationFrame(raf); render(); }
          try {
            const blob = await canvasToBlob(chart);
            const ok = await saveFile(`${base}-chart.png`, blob);
            return ok ? undefined : false;
          } catch (err) { console.warn(err); toast('Could not create the PNG', { type: 'error' }); return false; }
        },
      },
    ],
  });
  ro?.observe(preview);
  render();
  return dlg;
}

// ============================================================================
// Materials dialog
// ============================================================================
const MAT_PREFS = 'gridloom:craft:materials';
function openMaterialsDialog() {
  let threshold = clamp(Number(loadPrefs(MAT_PREFS).threshold) || 3, 1, 99999);
  let stats = null, plan = null;
  const summary = h('div', { class: 'cr-mat-summary' });
  const tableWrap = h('div', { class: 'cr-mat-wrap' });
  const unusedWrap = h('div', { class: 'cr-unused' });
  const rareInfo = h('span', { class: 'cr-rare-info' });
  const rareIn = h('input', { type: 'number', class: 'input', min: 1, max: 99999, value: threshold, style: { width: '72px' }, 'aria-label': 'Minimum cells' });
  const rareBtn = h('button', { class: 'btn btn-sm', on: { click: applyRare } }, 'Replace rare colors');
  rareIn.addEventListener('input', () => { const v = Math.round(Number(rareIn.value)); if (v >= 1) { threshold = v; updatePlan(); savePrefs(MAT_PREFS, { threshold }); } });

  function updatePlan() {
    plan = planRareMerge(stats, threshold);
    rareBtn.disabled = plan.colors === 0;
    rareInfo.textContent = plan.colors
      ? `Merges ${plan.colors} ${plural(plan.colors, 'color')} (${fmt(plan.cells)} ${plural(plan.cells, 'cell')}) into their nearest used color.`
      : `No color is used in fewer than ${threshold} ${plural(threshold, 'cell')}.`;
  }
  function applyRare() {
    if (!plan?.colors) return;
    if (!state.doc.layers.some((l) => !l.locked && l.visible)) { toast('All visible layers are locked', { type: 'warn' }); return; }
    const map = plan.map;
    const changed = editCels('Replace rare colors', 'frame', (cel, layer) => {
      if (!layer.visible) return;
      for (let i = 0; i < cel.length; i++) { const t = map.get(cel[i]); if (t !== undefined) cel[i] = t; }
    });
    toast(changed ? `Merged ${plan.colors} rare ${plural(plan.colors, 'color')}` : 'Nothing to merge on unlocked layers', { type: changed ? 'success' : 'info' });
    refresh();
  }
  function refresh() {
    if (!state.doc) return;
    stats = colorStats();
    const mode = getCraftMode();
    const d = state.doc;
    const k = stats.colors.length;
    const lines = [h('strong', {}, `${k} ${plural(k, 'color')}`), ` · ${fmt(stats.filled)} of ${fmt(stats.cells)} cells filled (${stats.cells ? ((stats.filled / stats.cells) * 100).toFixed(1) : 0}%)`];
    let extra = null;
    if (mode === 'beads') { const nb = Math.ceil(d.width / 29) * Math.ceil(d.height / 29); extra = `${fmt(stats.filled)} beads · ${nb} ${plural(nb, 'pegboard')} (29 × 29)`; }
    else if (mode === 'stitch') extra = `${fmt(stats.filled)} stitches · 14-count ${inch(d.width / 14)} × ${inch(d.height / 14)} in · 18-count ${inch(d.width / 18)} × ${inch(d.height / 18)} in`;
    else if (mode === 'knit') extra = `${d.height} rows × ${d.width} stitches`;
    else if (mode === 'mosaic') extra = `${fmt(stats.filled)} tiles`;
    else if (mode === 'led') extra = `${fmt(stats.filled)} of ${fmt(stats.cells)} LEDs lit`;
    summary.replaceChildren(...[h('div', {}, ...lines), extra && h('div', { class: 'cr-mat-extra' }, `${CRAFT_MODES[mode].label}: ${extra}`)].filter(Boolean));

    if (!k) {
      tableWrap.replaceChildren(h('div', { class: 'empty' }, 'The current frame has no colored cells yet.'));
    } else {
      const maxPct = stats.colors[0].pct || 1;
      const rows = stats.colors.slice(0, 1000).map((e) => h('tr', {
        class: 'cr-mat-row', tabindex: '0', title: `Use ${e.hex} as primary color`,
        on: {
          click: () => { setPrimary(e.color); toast(`Primary color ${e.hex}`); },
          keydown: (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); setPrimary(e.color); toast(`Primary color ${e.hex}`); } },
        },
      },
      h('td', { class: 'cr-c-sw' }, h('span', { class: 'swatch' }, h('i', { style: { background: packedToCss(e.color) } }))),
      h('td', { class: 'cr-c-sym' }, symbolChip(e.symbolIndex, { size: 22 })),
      h('td', { class: 'cr-c-hex' }, e.hex.toUpperCase()),
      h('td', { class: 'cr-c-name' }, e.name),
      h('td', { class: 'cr-c-num' }, fmt(e.count)),
      h('td', { class: 'cr-c-pct' },
        h('span', { class: 'cr-bar', 'aria-hidden': 'true' }, h('i', { style: { width: Math.max(2, (e.pct / maxPct) * 100) + '%', background: packedToCss(e.color) } })),
        h('span', {}, pctText(e.pct)))));
      const table = h('table', { class: 'cr-mat-table' },
        h('thead', {}, h('tr', {}, h('th', { class: 'cr-c-sw' }, h('span', { class: 'visually-hidden' }, 'Swatch')), h('th', { class: 'cr-c-sym' }, 'Sym'),
          h('th', {}, 'Hex'), h('th', { class: 'cr-c-name' }, 'Name'), h('th', { class: 'cr-c-num' }, 'Cells'), h('th', { class: 'cr-c-pct' }, '%'))),
        h('tbody', {}, rows),
        h('tfoot', {}, h('tr', {}, h('td', { class: 'cr-c-sw' }), h('td', { class: 'cr-c-sym' }), h('td', {}, 'Total'), h('td', { class: 'cr-c-name' }, `${k} ${plural(k, 'color')}`),
          h('td', { class: 'cr-c-num' }, fmt(stats.filled)), h('td', { class: 'cr-c-pct' }, '100%'))));
      tableWrap.replaceChildren(...[table, k > 1000 && h('div', { class: 'small muted cr-mat-more' }, `Showing the 1,000 most used of ${fmt(k)} colors.`)].filter(Boolean));
    }

    const un = stats.unused;
    unusedWrap.replaceChildren(
      h('div', { class: 'cr-group-label' }, `Unused palette colors (${un.length})`),
      un.length
        ? h('div', { class: 'cr-unused-list' }, un.map((e) => h('button', {
          class: 'cr-chip', title: `${e.hex.toUpperCase()} · ${e.name} — click to use`, 'aria-label': `${e.name} ${e.hex}`,
          on: { click: () => { setPrimary(e.color); toast(`Primary color ${e.hex}`); } },
        }, h('span', { class: 'swatch' }, h('i', { style: { background: packedToCss(e.color) } })), h('span', { class: 'cr-chip-hex' }, e.hex.toUpperCase()))))
        : h('div', { class: 'small muted' }, 'Every palette color is used in this frame.'));
    updatePlan();
  }

  const content = h('div', { class: 'cr-mat' },
    summary, tableWrap,
    h('div', { class: 'cr-rare' },
      h('div', { class: 'cr-rare-row' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Colors with fewer than'), rareIn, h('span', { class: 'field-label' }, 'cells')),
        rareBtn),
      rareInfo),
    unusedWrap);

  const offs = [];
  const dlg = openDialog({
    title: 'Materials & color stats', width: '640px', className: 'cr-dlg', content,
    onClose: () => offs.forEach((f) => f()),
    buttons: [
      { label: 'Copy CSV', onClick: () => { copyText(legendCSV(stats)); return false; } },
      { label: 'Save CSV', onClick: async () => { await saveFile(`${slugName(state.doc.name)}-materials.csv`, legendCSV(stats)); return false; } },
      { label: 'Done', primary: true },
    ],
  });
  let t = 0;
  const later = () => { clearTimeout(t); t = setTimeout(refresh, 60); };
  offs.push(bus.on('pixels:changed', later), bus.on('doc:changed', later), bus.on('frame:active', later), bus.on('craft:mode', later), () => clearTimeout(t));
  refresh();
  return dlg;
}

// ============================================================================
// Grid & craft mode dialog
// ============================================================================
const MOTIF = ['.AA.AA.B', 'AWAAAAAB', 'AAAAAAAC', '.AAAAA.C', '..AAA..D'];
const MOTIF_COLORS = { A: '#ff5b37', W: '#ffc2b3', B: '#ffcd75', C: '#41a6f6', D: '#38b764' };
const MODE_BG = {
  pixel: { bg: null, empty: null },
  beads: { bg: '#f1f1ef', empty: '#d9d9d6' },
  stitch: { bg: '#f4efe2', empty: null },
  knit: { bg: '#ebe7e1', empty: '#dcd6cd' },
  led: { bg: '#121214', empty: '#2b2b31' },
  mosaic: { bg: '#bfb9af', empty: '#e8e4dc' },
};

function drawCell(g, styleName, x, y, s, color, bg) {
  g.fillStyle = color; g.strokeStyle = color;
  switch (styleName) {
    case 'rounded': {
      const i = Math.max(0.5, s * 0.07), r = s * 0.28;
      g.beginPath();
      if (g.roundRect) g.roundRect(x + i, y + i, s - 2 * i, s - 2 * i, r); else g.rect(x + i, y + i, s - 2 * i, s - 2 * i);
      g.fill(); break;
    }
    case 'round': g.beginPath(); g.arc(x + s / 2, y + s / 2, s * 0.42, 0, Math.PI * 2); g.fill(); break;
    case 'bead':
      g.beginPath(); g.arc(x + s / 2, y + s / 2, s * 0.46, 0, Math.PI * 2); g.fill();
      g.fillStyle = bg || '#ffffff'; g.beginPath(); g.arc(x + s / 2, y + s / 2, s * 0.17, 0, Math.PI * 2); g.fill(); break;
    case 'stitch': {
      const p = s * 0.16;
      g.lineWidth = Math.max(1.5, s * 0.24); g.lineCap = 'round';
      g.beginPath(); g.moveTo(x + p, y + p); g.lineTo(x + s - p, y + s - p); g.moveTo(x + s - p, y + p); g.lineTo(x + p, y + s - p); g.stroke(); break;
    }
    default: g.fillRect(x, y, s, s);
  }
}

function drawModePreview(canvas, mode) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const cw = canvas.clientWidth || 120, ch = canvas.clientHeight || 56;
  canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const preset = CRAFT_MODES[mode], look = MODE_BG[mode];
  const rows = MOTIF.length;
  const s = Math.floor((ch - 8) / rows);
  const cols = Math.max(4, Math.floor((cw - 8) / s));
  const ox = Math.round((cw - cols * s) / 2), oy = Math.round((ch - rows * s) / 2);
  if (look.bg) { g.fillStyle = look.bg; g.fillRect(0, 0, cw, ch); }
  else {
    g.fillStyle = '#e4e4e1'; g.fillRect(0, 0, cw, ch);
    g.fillStyle = '#f6f6f4';
    const q = Math.max(3, s / 2);
    for (let y = 0; y < ch; y += q) for (let x = ((y / q) % 2) * q; x < cw; x += q * 2) g.fillRect(x, y, q, q);
  }
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const ch0 = MOTIF[y][x % MOTIF[0].length];
    const px = ox + x * s, py = oy + y * s;
    if (ch0 === '.') {
      if (mode === 'stitch') { g.fillStyle = '#d8d0bc'; g.fillRect(px - 0.5, py - 0.5, 1.2, 1.2); }
      else if (look.empty) drawCell(g, mode === 'beads' ? 'round' : preset.cellStyle, px + (mode === 'beads' ? s * 0.32 : 0), py + (mode === 'beads' ? s * 0.32 : 0), mode === 'beads' ? s * 0.36 : s, look.empty, look.bg);
      continue;
    }
    drawCell(g, preset.cellStyle, px, py, s, MOTIF_COLORS[ch0], look.bg);
  }
  if (mode === 'pixel') {
    g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 1;
    g.beginPath();
    for (let x = 0; x <= cols; x++) { g.moveTo(ox + x * s + 0.5, oy); g.lineTo(ox + x * s + 0.5, oy + rows * s); }
    for (let y = 0; y <= rows; y++) { g.moveTo(ox, oy + y * s + 0.5); g.lineTo(ox + cols * s, oy + y * s + 0.5); }
    g.stroke();
  }
}

function cssColorToHex(v) {
  if (!v) return null;
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = '#000'; c.fillStyle = v;
  const out = c.fillStyle;
  if (/^#[0-9a-f]{6}$/i.test(out)) return out;
  const m = out.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? '#' + [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('') : null;
}

function openGridDialog() {
  const V = state.view;
  const cards = MODE_KEYS.map((k) => {
    const cv = h('canvas', { class: 'cr-mode-prev', 'aria-hidden': 'true' });
    const btn = h('button', { class: 'cr-mode', type: 'button', 'aria-pressed': 'false', autofocus: k === getCraftMode(), on: { click: () => { applyCraftMode(k); sync(); } } },
      cv, h('span', { class: 'cr-mode-name' }, CRAFT_MODES[k].label), h('span', { class: 'cr-mode-desc' }, CRAFT_MODES[k].desc));
    return { k, btn, cv };
  });
  const styleSel = selectField({ label: 'Cell style', options: CELL_STYLES, value: V.cellStyle, onChange: (v) => setView({ cellStyle: v }) });
  const majorRange = rangeField({ label: 'Major line every', min: 0, max: 64, step: 1, value: V.showMajor === false ? 0 : V.majorEvery, onInput: (v) => { setView({ majorEvery: v, showMajor: v > 0 }); majorNote.textContent = v ? '' : 'off'; } });
  const majorNote = h('span', { class: 'small muted' }, '');
  const gridT = toggleField({ label: 'Show grid', checked: V.showGrid, onChange: (v) => setView({ showGrid: v }) });
  const checkerT = toggleField({ label: 'Checkerboard behind transparent cells', checked: V.checker, onChange: (v) => setView({ checker: v }) });
  let lastCustom = cssColorToHex(V.gridColor) || '#7f7f86';
  const colorIn = h('input', { type: 'color', class: 'cr-color', value: lastCustom, 'aria-label': 'Custom grid color' });
  const colorSeg = segmented({
    ariaLabel: 'Grid color', value: V.gridColor ? 'custom' : 'auto',
    choices: [{ value: 'auto', label: 'Auto', title: 'Follow the theme' }, { value: 'custom', label: 'Custom' }],
    onChange: (v) => setView({ gridColor: v === 'custom' ? colorIn.value : null }),
  });
  colorIn.addEventListener('input', () => { lastCustom = colorIn.value; setView({ gridColor: colorIn.value }); });

  function sync() {
    const mode = getCraftMode();
    for (const c of cards) { c.btn.classList.toggle('on', c.k === mode); c.btn.setAttribute('aria-pressed', String(c.k === mode)); }
    styleSel.select.value = state.view.cellStyle;
    const maj = state.view.showMajor === false ? 0 : state.view.majorEvery;
    majorRange.set(maj); majorNote.textContent = maj ? '' : 'off';
    gridT.set(state.view.showGrid); checkerT.set(state.view.checker);
    colorSeg.set(state.view.gridColor ? 'custom' : 'auto');
    colorIn.disabled = !state.view.gridColor;
    if (state.view.gridColor) { const hx = cssColorToHex(state.view.gridColor); if (hx) colorIn.value = hx; }
  }

  const content = h('div', { class: 'cr-grid-dlg' },
    h('div', { class: 'cr-group-label' }, 'Craft mode'),
    h('div', { class: 'cr-modes', role: 'group', 'aria-label': 'Craft mode' }, cards.map((c) => c.btn)),
    h('div', { class: 'cr-group-label' }, 'Grid'),
    h('div', { class: 'cr-grid-ctrls' },
      styleSel.el,
      h('div', { class: 'cr-line' }, majorRange.el, majorNote),
      gridT.el,
      h('div', { class: 'cr-line' }, h('span', { class: 'field-label' }, 'Grid color'), colorSeg.el, colorIn),
      checkerT.el),
    h('p', { class: 'small muted cr-note' }, 'Craft mode is saved with the project and sets the chart footer (bead, stitch and fabric counts).'));

  const off = bus.on('view:changed', sync);
  const off2 = bus.on('craft:mode', sync);
  const dlg = openDialog({ title: 'Grid & craft mode', width: '600px', className: 'cr-dlg', content, onClose: () => { off(); off2(); }, buttons: [{ label: 'Done', primary: true }] });
  sync();
  requestAnimationFrame(() => cards.forEach((c) => drawModePreview(c.cv, c.k)));
  return dlg;
}

// ============================================================================
// Status hint (beads / stitches)
// ============================================================================
let statusEl = null, statusWanted = false, statusTimer = 0, statusObs = null;
function scheduleStatus() { clearTimeout(statusTimer); statusTimer = setTimeout(updateStatus, 120); }
function updateStatus() {
  const bar = document.getElementById('statusbar');
  if (!bar || !state.doc) return;
  const mode = getCraftMode();
  statusWanted = mode === 'beads' || mode === 'stitch';
  if (!statusWanted) { statusEl?.remove(); return; }
  if (!statusEl) {
    statusEl = h('button', { class: 'cr-status', type: 'button', title: 'Materials & color stats', on: { click: () => runCommand('craft.materials') } });
  }
  const d = state.doc;
  const px = compositeFrame(d.activeFrame);
  let n = 0;
  for (let i = 0; i < px.length; i++) if (!isClear(px[i])) n++;
  let text;
  if (mode === 'beads') {
    const nb = Math.ceil(d.width / 29) * Math.ceil(d.height / 29);
    text = `${fmt(n)} ${plural(n, 'bead')} · ${nb} ${plural(nb, 'board')}`;
  } else {
    text = `${fmt(n)} ${plural(n, 'stitch', 'stitches')} · 14ct ${(d.width / 14).toFixed(1)}×${(d.height / 14).toFixed(1)}″`;
  }
  statusEl.replaceChildren(h('span', { class: `cr-status-ico cr-ico-${mode}`, 'aria-hidden': 'true' }), h('span', {}, text));
  statusEl.setAttribute('aria-label', `${CRAFT_MODES[mode].label}: ${text}. Open materials`);
  if (!statusEl.isConnected) bar.append(statusEl);
  if (!statusObs && typeof MutationObserver === 'function') {
    statusObs = new MutationObserver(() => { if (statusWanted && statusEl && !statusEl.isConnected) bar.append(statusEl); });
    statusObs.observe(bar, { childList: true });
  }
}

// ============================================================================
// init: commands + menus + listeners
// ============================================================================
const PATTERN_ICON = '<svg class="ico" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18M3 12h18"/></svg>';

export function init() {
  const hasDoc = () => !!state.doc;

  registerCommand({
    id: 'craft.chart', label: 'Export pattern chart…', icon: PATTERN_ICON, enabled: hasDoc, run: () => openChartDialog(),
    keywords: 'pattern chart print legend symbols bead cross stitch knitting export png csv key',
  });
  registerCommand({
    id: 'craft.materials', label: 'Materials & color stats…', enabled: hasDoc, run: () => openMaterialsDialog(),
    keywords: 'colour color count stats materials beads threads floss shopping list rare merge reduce',
  });
  registerCommand({
    id: 'view.gridSettings', label: 'Grid settings…', icon: PATTERN_ICON, run: () => openGridDialog(),
    keywords: 'grid craft mode cell style beads stitch knitting led mosaic major lines checkerboard colour',
  });
  for (const k of MODE_KEYS) {
    registerCommand({
      id: `craft.mode.${k}`, label: CRAFT_MODES[k].label, enabled: hasDoc,
      checked: () => getCraftMode() === k, run: () => applyCraftMode(k),
      keywords: `craft mode ${CRAFT_MODES[k].label} ${CRAFT_MODES[k].desc}`,
    });
  }
  registerCommand({
    id: 'pattern.offsetHalf', label: 'Offset by half (seamless check)', enabled: hasDoc, run: offsetHalf,
    keywords: 'seamless tile wrap offset shift half repeat pattern seam',
  });
  registerCommand({
    id: 'pattern.mirrorH', label: 'Mirror left → right', enabled: hasDoc, run: () => runCelOp('Mirror left → right', opMirrorH),
    keywords: 'symmetry mirror horizontal copy left half pattern',
  });
  registerCommand({
    id: 'pattern.mirrorV', label: 'Mirror top → bottom', enabled: hasDoc, run: () => runCelOp('Mirror top → bottom', opMirrorV),
    keywords: 'symmetry mirror vertical copy top half pattern',
  });
  registerCommand({
    id: 'pattern.mirror4', label: 'Kaleidoscope (mirror 4 ways)', enabled: hasDoc, run: () => runCelOp('Kaleidoscope', opMirror4),
    keywords: 'symmetry mirror quadrant kaleidoscope four way pattern',
  });
  registerCommand({
    id: 'pattern.rotate4', label: 'Pinwheel (rotate 4 ways)',
    enabled: () => { if (!state.doc) return false; const R = opRegion(); return R.w === R.h && R.w > 1; },
    run: () => runCelOp('Pinwheel', opRotate4, { square: true }),
    keywords: 'rotational symmetry rotate quadrant pinwheel four fold pattern square',
  });
  registerCommand({
    id: 'pattern.tileFill', label: 'Tile fill…', enabled: hasDoc, run: (arg) => tileFill(arg),
    keywords: 'tile repeat fill pattern selection brick half drop seamless',
  });

  addMenuItem('file', { command: 'craft.chart', group: 'export', order: 60 });
  addMenuItem('view', { command: 'view.gridSettings', group: 'grid', order: 40 });
  MODE_KEYS.forEach((k, i) => addMenuItem('view', { command: `craft.mode.${k}`, group: 'grid', order: 50 + i, submenu: 'Craft mode' }));
  ['pattern.offsetHalf', 'pattern.mirrorH', 'pattern.mirrorV', 'pattern.mirror4', 'pattern.rotate4', 'pattern.tileFill']
    .forEach((id, i) => addMenuItem('image', { command: id, group: 'pattern', order: 10 + i, submenu: 'Pattern' }));
  addMenuItem('image', { command: 'craft.materials', group: 'color', order: 20 });

  bus.on('doc:new', onDocNew);
  bus.on('view:changed', onViewChanged);
  for (const ev of ['pixels:changed', 'doc:changed', 'frame:active', 'craft:mode']) bus.on(ev, scheduleStatus);
  bus.on('app:ready', () => { lastAppliedMode = getCraftMode(); scheduleStatus(); });
}
