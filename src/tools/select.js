// Gridloom Studio — selection tools, move, clipboard and transforms.
//
// Tools (group 'select'):  move (V) · select-rect (M) · lasso (Q) · magic-wand (W)
// Commands: select.all/none/invert/reselect/grow/shrink/byColor/layerContent,
//           edit.cut/copy/copyMerged/paste/pasteNewLayer/delete,
//           image.flipH/flipV/rotateCW/rotateCCW/rotate180/cropToSelection/trim/shiftLeft/Right/Up/Down.
//
// Selection model: state.selection = { x, y, w, h, mask: Uint8Array(w*h) | null } — always normalised here
// (clipped to the doc, mask cropped to its tight bounds, all-ones mask -> null, empty -> null).
// Selection masks are never mutated in place; every change builds a new object.
//
// Floating paste: edit.paste opens a pending pixel edit (history.beginPixels) and keeps the pasted
// buffer "floating": every move/transform reverts to the pending "before" and re-pastes, so the pixels
// underneath survive until the paste is committed (Enter, tool switch, click outside, any other edit).
import {
  state, bus, history, paint, requestRender,
  registerTool, registerCommand, addMenuItem, setTool, getToolOption, setToolOption,
  commands, runCommand, isEnabled, formatShortcut,
  setSelection, getLayer, getCel, getCelIfExists, addLayer, transformCel,
  compositeFrame, pixelsToCanvas, canvasToBlob,
  svgIcon, ICONS, toast, contextMenu, isTyping,
} from '../core/index.js';

const SELECT_TOOLS = ['select-rect', 'lasso', 'magic-wand'];
const ACCENT = '#ff5b37';
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ------------------------------------------------------------------ icons
const I = {
  move: svgIcon('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  rect: svgIcon('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><path d="M11 4h2M11 20h2M4 11v2M20 11v2"/>'),
  lasso: svgIcon('<path d="M8 17.6C5 16.5 3 14.2 3 11.5 3 7.4 7 4 12 4s9 3.4 9 7.5-4 7.5-9 7.5c-.8 0-1.6-.1-2.3-.2"/><circle cx="7.6" cy="18.6" r="1.7"/><path d="M7.2 20.3c-.3.9-.9 1.7-2 1.7"/>'),
  wand: svgIcon('<path d="M4 20L14 10"/><path d="M12.5 8.5l3 3"/><path d="M17 3l.7 1.3L19 5l-1.3.7L17 7l-.7-1.3L15 5l1.3-.7z"/><path d="M20.5 10v2.5M19.25 11.25h2.5M9 3v2.5M7.75 4.25h2.5"/>'),
  mReplace: svgIcon('<rect x="5" y="5" width="14" height="14" rx="1.5"/>'),
  mAdd: svgIcon('<path d="M4 4h10v6h6v10H10v-6H4z"/>'),
  mSub: svgIcon('<path d="M4 4h10v6h-4v4H4z"/><path d="M14 10h6v10H10v-6" stroke-dasharray="2 2.4"/>'),
  mInt: svgIcon('<path d="M10 10V4h10v10h-6M10 14v6H4V10h6" stroke-dasharray="2 2.4"/><rect x="10" y="10" width="4" height="4" fill="currentColor"/>'),
  flipH: svgIcon('<path d="M12 3v18"/><path d="M8.5 7.5L4 12l4.5 4.5z"/><path d="M15.5 7.5L20 12l-4.5 4.5z"/>'),
  flipV: svgIcon('<path d="M3 12h18"/><path d="M7.5 8.5L12 4l4.5 4.5z"/><path d="M7.5 15.5L12 20l4.5-4.5z"/>'),
  rotCW: svgIcon('<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v5h-5"/>'),
  rotCCW: svgIcon('<path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/>'),
  crop: svgIcon('<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>'),
  cut: svgIcon('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"/>'),
  paste: svgIcon('<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>'),
  all: svgIcon('<rect x="4" y="4" width="16" height="16" rx="1.5" stroke-dasharray="2.5 2.5"/><path d="M8.5 12l2.5 2.5 4.5-5"/>'),
  trim: svgIcon('<path d="M4 4h4M4 4v4M20 4h-4M20 4v4M4 20h4M4 20v-4M20 20h-4M20 20v-4"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>'),
};

const MODE_CHOICES = [
  { value: 'replace', label: 'New', icon: I.mReplace },
  { value: 'add', label: 'Add', icon: I.mAdd },
  { value: 'subtract', label: 'Subtract', icon: I.mSub },
  { value: 'intersect', label: 'Intersect', icon: I.mInt },
];
const MODE_OPTION = { key: 'mode', label: 'Mode', type: 'select', choices: MODE_CHOICES, default: 'replace' };

// ------------------------------------------------------------------ selection geometry
/** Clip to the doc, crop the mask to its tight bounds, all-ones mask -> null, empty -> null. */
export function normalizeSel(sel) {
  if (!sel || !state.doc) return null;
  const W = state.doc.width, H = state.doc.height;
  const { x, y, w, h, mask } = sel;
  if (!(w > 0 && h > 0)) return null;
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
  if (x1 <= x0 || y1 <= y0) return null;
  if (!mask) return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, mask: null };
  let minX = x1, minY = y1, maxX = -1, maxY = -1, count = 0;
  for (let yy = y0; yy < y1; yy++) {
    const row = (yy - y) * w - x;
    let any = false;
    for (let xx = x0; xx < x1; xx++) {
      if (!mask[row + xx]) continue;
      count++; any = true;
      if (xx < minX) minX = xx;
      if (xx > maxX) maxX = xx;
    }
    if (any) { if (yy < minY) minY = yy; maxY = yy; }
  }
  if (!count) return null;
  const nw = maxX - minX + 1, nh = maxY - minY + 1;
  if (count === nw * nh) return { x: minX, y: minY, w: nw, h: nh, mask: null };
  const m = new Uint8Array(nw * nh);
  for (let j = 0; j < nh; j++) {
    const src = (minY + j - y) * w + (minX - x);
    for (let i = 0; i < nw; i++) m[j * nw + i] = mask[src + i] ? 1 : 0;
  }
  return { x: minX, y: minY, w: nw, h: nh, mask: m };
}

function selHas(s, x, y) {
  if (!s || x < s.x || y < s.y || x >= s.x + s.w || y >= s.y + s.h) return false;
  return !s.mask || s.mask[(y - s.y) * s.w + (x - s.x)] !== 0;
}

const fullRegion = () => ({ x: 0, y: 0, w: state.doc.width, h: state.doc.height, mask: null });
const isFullDoc = (s) => !!s && !s.mask && s.x === 0 && s.y === 0 && s.w === state.doc.width && s.h === state.doc.height;

function rectFromCells(ax, ay, bx, by) {
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax) + 1, h: Math.abs(by - ay) + 1, mask: null };
}

/** Combine `shape` into `base` with mode replace | add | subtract | intersect. Returns a normalised sel. */
export function combineSel(base, shape, mode = 'replace') {
  base = normalizeSel(base); shape = normalizeSel(shape);
  if (mode === 'add') { if (!base) return shape; if (!shape) return base; }
  else if (mode === 'subtract') { if (!base) return null; if (!shape) return base; }
  else if (mode === 'intersect') { if (!base || !shape) return null; }
  else return shape;
  let x0, y0, x1, y1;
  if (mode === 'add') {
    x0 = Math.min(base.x, shape.x); y0 = Math.min(base.y, shape.y);
    x1 = Math.max(base.x + base.w, shape.x + shape.w); y1 = Math.max(base.y + base.h, shape.y + shape.h);
  } else if (mode === 'subtract') {
    x0 = base.x; y0 = base.y; x1 = base.x + base.w; y1 = base.y + base.h;
  } else {
    x0 = Math.max(base.x, shape.x); y0 = Math.max(base.y, shape.y);
    x1 = Math.min(base.x + base.w, shape.x + shape.w); y1 = Math.min(base.y + base.h, shape.y + shape.h);
    if (x1 <= x0 || y1 <= y0) return null;
  }
  const w = x1 - x0, h = y1 - y0, m = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const a = selHas(base, x, y), b = selHas(shape, x, y);
      if (mode === 'add' ? a || b : mode === 'subtract' ? a && !b : a && b) m[(y - y0) * w + (x - x0)] = 1;
    }
  }
  return normalizeSel({ x: x0, y: y0, w, h, mask: m });
}

const docMaskToSel = (m) => normalizeSel({ x: 0, y: 0, w: state.doc.width, h: state.doc.height, mask: m });

function selToDocMask(sel) {
  const W = state.doc.width, H = state.doc.height, m = new Uint8Array(W * H);
  const s = normalizeSel(sel);
  if (!s) return m;
  for (let j = 0; j < s.h; j++) {
    const row = (s.y + j) * W + s.x;
    if (!s.mask) m.fill(1, row, row + s.w);
    else for (let i = 0; i < s.w; i++) m[row + i] = s.mask[j * s.w + i];
  }
  return m;
}

const wrapI = (v, n) => ((v % n) + n) % n;

/** Selection for a w×h mask placed at (x, y); wraps around the edges in tile mode. */
function placeSel(mask, w, h, x, y) {
  const W = state.doc.width, H = state.doc.height;
  if (!state.wrap || (x >= 0 && y >= 0 && x + w <= W && y + h <= H)) return normalizeSel({ x, y, w, h, mask });
  const m = new Uint8Array(W * H);
  for (let j = 0; j < h; j++) {
    const ty = wrapI(y + j, H);
    for (let i = 0; i < w; i++) if (!mask || mask[j * w + i]) m[ty * W + wrapI(x + i, W)] = 1;
  }
  return docMaskToSel(m);
}
const shiftSel = (s, dx, dy) => (s ? placeSel(s.mask, s.w, s.h, s.x + dx, s.y + dy) : null);

/** Move only the outline, clamped so it never leaves the canvas (no shape loss). */
function moveOutline(s, dx, dy) {
  const W = state.doc.width, H = state.doc.height;
  dx = Math.max(-s.x, Math.min(W - s.x - s.w, dx));
  dy = Math.max(-s.y, Math.min(H - s.y - s.h, dy));
  return dx || dy ? { x: s.x + dx, y: s.y + dy, w: s.w, h: s.h, mask: s.mask } : s;
}

/** Even-odd polygon fill using a cell-centre test. pts = [[fx, fy], ...] in float cell coords. */
export function rasterPolygon(pts) {
  const W = state.doc.width, H = state.doc.height, n = pts.length;
  if (n < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [px, py] of pts) {
    if (px < minX) minX = px; if (px > maxX) maxX = px;
    if (py < minY) minY = py; if (py > maxY) maxY = py;
  }
  const x0 = Math.max(0, Math.floor(minX)), y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(W, Math.ceil(maxX)), y1 = Math.min(H, Math.ceil(maxY));
  if (x1 <= x0 || y1 <= y0) return null;
  const w = x1 - x0, h = y1 - y0, m = new Uint8Array(w * h), xs = [];
  for (let y = y0; y < y1; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ay = pts[j][1], by = pts[i][1];
      if ((ay <= cy) !== (by <= cy)) xs.push(pts[j][0] + ((cy - ay) * (pts[i][0] - pts[j][0])) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const s = Math.max(x0, Math.ceil(xs[k] - 0.5)), e = Math.min(x1, Math.ceil(xs[k + 1] - 0.5));
      for (let x = s; x < e; x++) m[(y - y0) * w + (x - x0)] = 1;
    }
  }
  return normalizeSel({ x: x0, y: y0, w, h, mask: m });
}

/** Channel-wise colour match; tolerance threshold 0..255. Fully transparent pixels all match each other. */
function colorsMatch(a, b, thr) {
  if (a === b) return true;
  const aa = a >>> 24, ba = b >>> 24;
  if (aa === 0 && ba === 0) return true;
  if (thr <= 0) return false;
  if (aa === 0 || ba === 0) return Math.abs(aa - ba) <= thr;
  return Math.abs(aa - ba) <= thr && Math.abs((a & 255) - (b & 255)) <= thr &&
    Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)) <= thr && Math.abs(((a >>> 16) & 255) - ((b >>> 16) & 255)) <= thr;
}

/** Magic-wand region as a doc-sized mask selection. */
export function wandSelection(src, sx, sy, { tolerance = 0, contiguous = true, diagonal = false } = {}) {
  const W = state.doc.width, H = state.doc.height, N = W * H;
  const thr = Math.round(Math.max(0, Math.min(100, Number(tolerance) || 0)) * 2.55);
  const target = src[sy * W + sx];
  const m = new Uint8Array(N);
  if (!contiguous) {
    for (let i = 0; i < N; i++) if (colorsMatch(src[i], target, thr)) m[i] = 1;
    return docMaskToSel(m);
  }
  const wrap = state.wrap;
  const seen = new Uint8Array(N), stack = new Int32Array(N);
  let sp = 0;
  const start = sy * W + sx;
  stack[sp++] = start; seen[start] = 1;
  const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const D8 = [...D4, [1, 1], [1, -1], [-1, 1], [-1, -1]];
  const dirs = diagonal ? D8 : D4;
  while (sp) {
    const i = stack[--sp];
    if (!colorsMatch(src[i], target, thr)) continue;
    m[i] = 1;
    const x = i % W, y = (i - x) / W;
    for (const [dx, dy] of dirs) {
      let nx = x + dx, ny = y + dy;
      if (wrap) { nx = wrapI(nx, W); ny = wrapI(ny, H); }
      else if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (!seen[ni]) { seen[ni] = 1; stack[sp++] = ni; }
    }
  }
  return docMaskToSel(m);
}

/** One step of 8-neighbour dilation (grow) or erosion (shrink); outside the canvas counts as unselected. */
function morphOnce(m, W, H, erode) {
  const t = new Uint8Array(W * H), o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = 0; x < W; x++) {
      const l = x > 0 ? m[r + x - 1] : 0, c = m[r + x], rr = x < W - 1 ? m[r + x + 1] : 0;
      t[r + x] = erode ? l & c & rr : l | c | rr;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x, u = y > 0 ? t[i - W] : 0, d = y < H - 1 ? t[i + W] : 0;
      o[i] = erode ? u & t[i] & d : u | t[i] | d;
    }
  }
  return o;
}

// ------------------------------------------------------------------ pixel buffers
/** Copy the cells of `r` (a selection-shaped region inside the doc) out of a doc-sized array. */
function extractRegion(src, r) {
  const W = state.doc.width, out = new Uint32Array(r.w * r.h);
  for (let j = 0; j < r.h; j++) {
    const row = (r.y + j) * W + r.x;
    for (let i = 0; i < r.w; i++) if (!r.mask || r.mask[j * r.w + i]) out[j * r.w + i] = src[row + i];
  }
  return out;
}

function clearRegion(cel, r) {
  const W = state.doc.width;
  for (let j = 0; j < r.h; j++) {
    const row = (r.y + j) * W + r.x;
    if (!r.mask) cel.fill(0, row, row + r.w);
    else for (let i = 0; i < r.w; i++) if (r.mask[j * r.w + i]) cel[row + i] = 0;
  }
}

/** Paste a buffer at (px, py): honours the mask shape, skips transparent pixels, clips or wraps (tile mode). */
function pasteBuffer(cel, buf, bw, bh, mask, px, py) {
  const W = state.doc.width, H = state.doc.height, wrap = state.wrap;
  for (let j = 0; j < bh; j++) {
    let ty = py + j;
    if (wrap) ty = wrapI(ty, H); else if (ty < 0 || ty >= H) continue;
    for (let i = 0; i < bw; i++) {
      const k = j * bw + i;
      if (mask && !mask[k]) continue;
      const v = buf[k];
      if (!(v >>> 24)) continue;
      let tx = px + i;
      if (wrap) tx = wrapI(tx, W); else if (tx < 0 || tx >= W) continue;
      cel[ty * W + tx] = v;
    }
  }
}

/** Source-coordinate map for a transform: (destX, destY) -> [srcX, srcY] for a w×h source. */
function srcMap(kind, w, h) {
  switch (kind) {
    case 'flipH': return (x, y) => [w - 1 - x, y];
    case 'flipV': return (x, y) => [x, h - 1 - y];
    case 'rotate180': return (x, y) => [w - 1 - x, h - 1 - y];
    case 'rotateCW': return (x, y) => [y, h - 1 - x];
    case 'rotateCCW': return (x, y) => [w - 1 - y, x];
    default: throw new Error('unknown transform ' + kind);
  }
}
const swapsDims = (kind) => kind === 'rotateCW' || kind === 'rotateCCW';

function transformBuffer(buf, mask, w, h, kind) {
  const nw = swapsDims(kind) ? h : w, nh = swapsDims(kind) ? w : h;
  const map = srcMap(kind, w, h);
  const nb = new Uint32Array(nw * nh), nm = mask ? new Uint8Array(nw * nh) : null;
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      const [sx, sy] = map(x, y), si = sy * w + sx;
      nb[y * nw + x] = buf[si];
      if (nm) nm[y * nw + x] = mask[si];
    }
  }
  return { buf: nb, mask: nm, w: nw, h: nh };
}

// ------------------------------------------------------------------ selection memory (reselect + undo)
let curSel = null;     // last non-null selection seen
let lastSel = null;    // the selection that was dropped most recently (for select.reselect)
let lastXform = null;  // { sel, cx, cy } — keeps the exact centre across repeated rotations

// Selection isn't part of core history, so we remember it next to our own pixel entries:
// undoing a move / nudge / paste / selection transform restores where the outline was.
let histU = [], histR = [];
let selfPushing = false;
const selRecs = [];

function recordSel(label, before, after) {
  const i = histU.length - 1;
  if (i >= 0 && histU[i] === label) selRecs[i] = { label, before, after };
}

function onHistoryChanged() {
  const { undo: nu, redo: nr } = history.list();
  const ou = histU, or = histR;
  histU = nu; histR = nr;
  if (!selfPushing && nu.length === ou.length - 1 && nr.length === or.length + 1 && nr[0] === ou[ou.length - 1]) {
    const rec = selRecs[nu.length];
    if (rec && rec.label === nr[0]) setSelection(normalizeSel(rec.before));
    return;
  }
  if (!selfPushing && nu.length === ou.length + 1 && nr.length === or.length - 1 && nu[nu.length - 1] === or[0]) {
    const rec = selRecs[nu.length - 1];
    if (rec && rec.label === nu[nu.length - 1]) setSelection(normalizeSel(rec.after));
    return;
  }
  // a new entry was pushed (or the history was cleared / trimmed)
  if (!nu.length) selRecs.length = 0;
  else {
    const dropped = Math.max(0, ou.length + 1 - nu.length);
    if (dropped) selRecs.splice(0, dropped);
    if (selRecs.length > nu.length - 1) selRecs.length = nu.length - 1;
  }
  // somebody else committed our floating paste (undo, layer switch, another edit...)
  if (floating && !history.isPending()) {
    const f = floating; floating = null;
    f.ended = true;
    if (nu.length) recordSel(f.label, f.prevSel, state.selection);
  }
}

/** Run history.endPixels() for one of our own edits and remember the selection around it. */
function endOwnEdit(label, before, after) {
  selfPushing = true;
  let changed = false;
  try { changed = history.endPixels(); } finally { selfPushing = false; }
  if (changed) recordSel(label, before, after);
  return changed;
}

// ------------------------------------------------------------------ floating paste
let floating = null;
// { pixels, mask, w, h, cx, cy (float centre), layerId, frameId, prevSel, label, newLayerId, doc }

const floatPos = (f) => [Math.floor(f.cx - f.w / 2), Math.floor(f.cy - f.h / 2)];

function syncFloating() {
  if (floating && (!history.isPending() || floating.doc !== state.doc || !getLayer(floating.layerId))) floating = null;
  return floating;
}

function renderFloating() {
  const f = floating;
  if (!f) return;
  history.revertPending();
  const cel = getCel(f.layerId, f.frameId);
  const [x, y] = floatPos(f);
  pasteBuffer(cel, f.pixels, f.w, f.h, f.mask, x, y);
  setSelection(placeSel(f.mask, f.w, f.h, x, y));
  requestRender();
}

function beginFloating({ pixels, mask, w, h, x, y, label = 'Paste', newLayerName = null }) {
  if (!state.doc || !w || !h) return false;
  if (gesture) cancelGesture();
  if (syncFloating()) commitFloating();
  if (!newLayerName && !paint.canEditActive()) return false;
  const prevSel = state.selection;
  if (state.tool !== 'move') setTool('move');
  let newLayerId = null;
  if (newLayerName) newLayerId = addLayer({ name: newLayerName, select: true })?.id || null;
  const d = state.doc;
  history.beginPixels(label);
  floating = {
    pixels, mask, w, h, cx: x + w / 2, cy: y + h / 2,
    layerId: d.activeLayer, frameId: d.activeFrame, prevSel, label, newLayerId, doc: d,
  };
  renderFloating();
  return true;
}

function commitFloating() {
  const f = floating;
  floating = null;
  if (f) f.ended = true;
  if (!f || !history.isPending()) return false;
  return endOwnEdit(f.label, f.prevSel, state.selection);
}

function cancelFloating({ keepSelection = false } = {}) {
  const f = floating;
  floating = null;
  if (!f) return;
  f.ended = true;
  const cur = state.selection;
  if (history.isPending()) history.cancelPixels();
  // "Paste as new layer" created a layer just for this paste — take it back out.
  if (f.newLayerId && getLayer(f.newLayerId) && state.doc.activeLayer === f.newLayerId && history.info().undoLabel === 'Add layer') {
    history.undo();
  }
  setSelection(normalizeSel(keepSelection ? cur : f.prevSel));
}

/** The viewport aborts a cancelled gesture with history.cancelPixels(), which would also throw away a floating
 *  paste that merely got dragged (Escape mid-drag, or a second finger starting a pinch). The cancel restores
 *  exactly the paste's "before" pixels, so re-opening the pending edit afterwards is lossless. */
function reviveFloating(f) {
  if (!f || f.ended || floating || history.isPending()) return;
  if (f.doc !== state.doc || !getLayer(f.layerId) || state.doc.activeLayer !== f.layerId || state.doc.activeFrame !== f.frameId) return;
  history.beginPixels(f.label);
  floating = f;
  renderFloating();
}

function insideFloating(x, y) {
  const f = floating;
  if (!f) return false;
  const [fx, fy] = floatPos(f);
  return x >= fx && y >= fy && x < fx + f.w && y < fy + f.h;
}

// ------------------------------------------------------------------ gestures
let gesture = null;
let cancelEvent = null; // the DOM event (if any) during which a gesture was last cancelled
let hoverInfo = null; // { fx, fy, mode } for the modifier badge

const fxOf = (e) => (typeof e.fx === 'number' ? e.fx : e.x + 0.5);
const fyOf = (e) => (typeof e.fy === 'number' ? e.fy : e.y + 0.5);

function gestureBase(e) {
  const n = e.native;
  return {
    sx: e.x, sy: e.y, fx0: fxOf(e), fy0: fyOf(e), lastFx: fxOf(e), lastFy: fyOf(e),
    nx: n && typeof n.clientX === 'number' ? n.clientX : null, ny: n && typeof n.clientY === 'number' ? n.clientY : null,
    moved: false, doc: state.doc,
  };
}

function movedEnough(g, e) {
  const n = e.native;
  if (g.nx != null && n && typeof n.clientX === 'number') {
    return Math.hypot(n.clientX - g.nx, n.clientY - g.ny) >= (e.pointerType === 'touch' || e.pointerType === 'pen' ? 7 : 3);
  }
  return e.x !== g.sx || e.y !== g.sy || Math.abs(fxOf(e) - g.fx0) > 0.5 || Math.abs(fyOf(e) - g.fy0) > 0.5;
}

function modeFor(toolId, e) {
  if (e.shift && e.alt) return 'intersect';
  if (e.shift) return 'add';
  if (e.alt) return 'subtract';
  return getToolOption(toolId, 'mode') || 'replace';
}

/** Start dragging pixels (or the floating paste, or just the outline). */
function beginMove(e, { clone = false, outline = false, fromSelect = false } = {}) {
  const base = { ...gestureBase(e), fromSelect };
  if (syncFloating()) {
    if (insideFloating(e.x, e.y) || selHas(state.selection, e.x, e.y)) {
      gesture = { ...base, kind: 'float', cx0: floating.cx, cy0: floating.cy, dx: 0, dy: 0 };
    } else {
      commitFloating(); // click outside the floating paste commits it
      gesture = { kind: 'none' };
    }
    return;
  }
  const sel0 = state.selection;
  if (outline) {
    gesture = sel0 ? { ...base, kind: 'outline', sel0, dx: 0, dy: 0 } : { kind: 'none' };
    return;
  }
  if (!paint.canEditActive()) { gesture = { kind: 'none' }; return; }
  const d = state.doc;
  const region = sel0 || fullRegion();
  const label = clone ? 'Duplicate pixels' : 'Move pixels';
  history.beginPixels(label);
  gesture = {
    ...base, kind: 'move', label, region, clone, sel0, dx: 0, dy: 0,
    layerId: d.activeLayer, frameId: d.activeFrame,
    pixels: extractRegion(getCel(d.activeLayer, d.activeFrame), region),
  };
}

function updateMove(e) {
  const g = gesture;
  if (g.doc !== state.doc) { gesture = { kind: 'none' }; return; }
  if (!g.moved && movedEnough(g, e)) g.moved = true;
  g.lastFx = fxOf(e); g.lastFy = fyOf(e);
  const dx = e.x - g.sx, dy = e.y - g.sy;
  if (dx === g.dx && dy === g.dy) { requestRender(); return; }
  if (g.kind === 'float') {
    if (!syncFloating()) { gesture = { kind: 'none' }; return; }
    g.dx = dx; g.dy = dy;
    floating.cx = g.cx0 + dx; floating.cy = g.cy0 + dy;
    renderFloating();
  } else if (g.kind === 'outline') {
    g.dx = dx; g.dy = dy;
    setSelection(moveOutline(g.sel0, dx, dy));
  } else if (g.kind === 'move') {
    if (!history.isPending()) { gesture = { kind: 'none' }; return; } // edit was committed under us
    g.dx = dx; g.dy = dy;
    history.revertPending();
    const cel = getCel(g.layerId, g.frameId);
    if (!g.clone) clearRegion(cel, g.region);
    pasteBuffer(cel, g.pixels, g.region.w, g.region.h, g.region.mask, g.region.x + dx, g.region.y + dy);
    if (g.sel0) setSelection(shiftSel(g.sel0, dx, dy));
    requestRender();
  }
}

function endMove() {
  const g = gesture;
  gesture = null;
  if (g.kind === 'move') {
    if (!history.isPending()) return;
    const changed = endOwnEdit(g.label, g.sel0, state.selection);
    // a plain click inside the selection with the marquee tool drops the selection
    if (!changed && g.fromSelect && !g.moved) setSelection(null);
  } else if (g.kind === 'outline') {
    if (g.fromSelect && !g.moved) setSelection(null);
  }
  requestRender();
}

function cancelGesture() {
  const g = gesture;
  gesture = null;
  if (!g || g.kind === 'none') return;
  cancelEvent = typeof window !== 'undefined' ? window.event || null : null;
  if (g.doc !== state.doc) return;
  switch (g.kind) {
    case 'move':
      if (history.isPending()) history.cancelPixels();
      setSelection(normalizeSel(g.sel0));
      break;
    case 'float':
      if (syncFloating()) {
        const f = floating;
        f.cx = g.cx0; f.cy = g.cy0;
        renderFloating();
        queueMicrotask(() => reviveFloating(f));
      }
      break;
    case 'outline':
      setSelection(normalizeSel(g.sel0));
      break;
    case 'rect': case 'lasso':
      setSelection(normalizeSel(g.base));
      break;
  }
  requestRender();
}

const isMoveKind = (g) => g && (g.kind === 'move' || g.kind === 'float' || g.kind === 'outline');

// ---- select-rect
function rectDown(e) {
  if (e.button === 2) { openContextMenu(e); gesture = { kind: 'none' }; return; }
  if (syncFloating()) commitFloating();
  const plain = !e.shift && !e.alt;
  if (plain && (getToolOption('select-rect', 'mode') || 'replace') === 'replace' && selHas(state.selection, e.x, e.y)) {
    beginMove(e, { outline: !!e.mod, fromSelect: true }); // drag inside the selection moves its pixels
    return;
  }
  gesture = { ...gestureBase(e), kind: 'rect', mode: modeFor('select-rect', e), base: state.selection, cur: null };
}
function rectMove(e) {
  const g = gesture;
  if (!g) return;
  if (isMoveKind(g)) { updateMove(e); return; }
  if (g.kind !== 'rect') return;
  if (g.doc !== state.doc) { gesture = { kind: 'none' }; return; }
  if (!g.moved && movedEnough(g, e)) g.moved = true;
  if (!g.moved) return;
  const r = rectFromCells(g.sx, g.sy, e.x, e.y);
  if (g.cur && g.cur.x === r.x && g.cur.y === r.y && g.cur.w === r.w && g.cur.h === r.h) return;
  g.cur = r;
  setSelection(combineSel(g.base, r, g.mode));
}
function rectUp(e) {
  const g = gesture;
  if (!g) return;
  if (isMoveKind(g)) { if (e) updateMove(e); endMove(); return; }
  if (g.kind === 'rect') {
    if (e) rectMove(e);
    if (!g.moved && g.mode === 'replace') setSelection(null); // click without drag deselects
  }
  gesture = null;
  requestRender();
}

// ---- lasso
function lassoDown(e) {
  if (e.button === 2) { openContextMenu(e); gesture = { kind: 'none' }; return; }
  if (syncFloating()) commitFloating();
  gesture = { ...gestureBase(e), kind: 'lasso', mode: modeFor('lasso', e), base: state.selection, pts: [[fxOf(e), fyOf(e)]] };
}
function lassoMove(e) {
  const g = gesture;
  if (!g || g.kind !== 'lasso') return;
  if (g.doc !== state.doc) { gesture = { kind: 'none' }; return; }
  if (!g.moved && movedEnough(g, e)) g.moved = true;
  const fx = fxOf(e), fy = fyOf(e), last = g.pts[g.pts.length - 1];
  if (Math.abs(fx - last[0]) + Math.abs(fy - last[1]) >= 0.2) { g.pts.push([fx, fy]); requestRender(); }
}
function lassoUp(e) {
  const g = gesture;
  gesture = null;
  if (!g || g.kind !== 'lasso') { requestRender(); return; }
  if (e) {
    const fx = fxOf(e), fy = fyOf(e), last = g.pts[g.pts.length - 1];
    if (fx !== last[0] || fy !== last[1]) g.pts.push([fx, fy]);
    if (!g.moved && movedEnough(g, e)) g.moved = true;
  }
  if (g.doc !== state.doc) return;
  if (!g.moved || g.pts.length < 3) {
    if (g.mode === 'replace') setSelection(null);
  } else {
    setSelection(combineSel(g.base, rasterPolygon(g.pts), g.mode));
  }
  requestRender();
}

// ---- magic wand
function wandDown(e) {
  if (e.button === 2) { openContextMenu(e); gesture = { kind: 'none' }; return; }
  if (syncFloating()) commitFloating();
  gesture = null;
  const d = state.doc;
  const mode = modeFor('magic-wand', e);
  let { x, y } = e;
  if (state.wrap) { x = wrapI(x, d.width); y = wrapI(y, d.height); }
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) {
    if (mode === 'replace') setSelection(null);
    return;
  }
  const merged = getToolOption('magic-wand', 'sample') === 'merged';
  const src = merged ? compositeFrame(d.activeFrame)
    : getCelIfExists(d, d.activeLayer, d.activeFrame) || new Uint32Array(d.width * d.height);
  const shape = wandSelection(src, x, y, {
    tolerance: getToolOption('magic-wand', 'tolerance'),
    contiguous: getToolOption('magic-wand', 'contiguous') !== false,
    diagonal: !!getToolOption('magic-wand', 'diagonal'),
  });
  setSelection(combineSel(state.selection, shape, mode));
}

// ---- move tool
function moveDown(e) {
  if (e.button === 2) { openContextMenu(e); gesture = { kind: 'none' }; return; }
  beginMove(e, { clone: !!e.alt || !!getToolOption('move', 'cloneMode'), outline: !!e.mod });
}
function moveMove(e) { if (isMoveKind(gesture)) updateMove(e); }
function moveUp(e) {
  if (isMoveKind(gesture)) { if (e) updateMove(e); endMove(); return; }
  gesture = null;
}

/** Arrow-key nudge with the move tool: floating paste moves freely; otherwise one undo step per press. */
function nudge(dx, dy) {
  if (gesture) return;
  if (syncFloating()) { floating.cx += dx; floating.cy += dy; renderFloating(); return; }
  if (!paint.canEditActive()) return;
  const d = state.doc, sel0 = state.selection, region = sel0 || fullRegion();
  history.beginPixels('Nudge');
  const cel = getCel(d.activeLayer, d.activeFrame);
  const px = extractRegion(cel, region);
  clearRegion(cel, region);
  pasteBuffer(cel, px, region.w, region.h, region.mask, region.x + dx, region.y + dy);
  const after = sel0 ? shiftSel(sel0, dx, dy) : null;
  if (sel0) setSelection(after);
  endOwnEdit('Nudge', sel0, after);
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function escapeKey(ev) {
  if (gesture && gesture.kind !== 'none') { cancelGesture(); return true; }
  if (cancelEvent && cancelEvent === ev) return true; // this very Escape already cancelled a gesture (viewport)
  return false;
}

function moveKey(ev) {
  if (ev.type && ev.type !== 'keydown') return false;
  if (isTyping(ev)) return false;
  const k = ev.key;
  if (k === 'Escape') {
    if (escapeKey(ev)) return true;
    if (syncFloating()) { cancelFloating(); return true; }
    return false;
  }
  if (k === 'Enter') {
    if (syncFloating()) { if (!gesture) commitFloating(); return true; }
    return false;
  }
  const dir = ARROWS[k];
  if (dir && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const n = ev.shiftKey ? 8 : 1;
    nudge(dir[0] * n, dir[1] * n);
    return true;
  }
  return false;
}

function selectKey(ev) {
  if (ev.type && ev.type !== 'keydown') return false;
  if (isTyping(ev)) return false;
  if (ev.key === 'Escape') return escapeKey(ev);
  const dir = ARROWS[ev.key];
  if (dir && state.selection && !gesture && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    const n = ev.shiftKey ? 8 : 1;
    setSelection(moveOutline(state.selection, dir[0] * n, dir[1] * n));
    return true;
  }
  return false;
}

function hoverFor(toolId) {
  return (e) => {
    const mode = e.shift || e.alt ? modeFor(toolId, e) : getToolOption(toolId, 'mode') || 'replace';
    const next = { fx: fxOf(e), fy: fyOf(e), mode };
    const changed = !hoverInfo || hoverInfo.mode !== mode || (mode !== 'replace' && (hoverInfo.fx !== next.fx || hoverInfo.fy !== next.fy));
    hoverInfo = next;
    if (changed) requestRender();
  };
}

// ------------------------------------------------------------------ overlay drawing
function screenRect(vp, x, y, w, h) {
  const [sx, sy] = vp.toScreen(x, y), [ex, ey] = vp.toScreen(x + w, y + h);
  return [sx, sy, ex - sx, ey - sy];
}

function dashedBox(g, x, y, w, h) {
  g.save();
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0,0,0,.6)';
  g.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(0, Math.round(w) - 1), Math.max(0, Math.round(h) - 1));
  g.setLineDash([4, 4]);
  g.strokeStyle = ACCENT;
  g.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(0, Math.round(w) - 1), Math.max(0, Math.round(h) - 1));
  g.restore();
}

function drawLabel(g, vp, text, x, y) {
  g.save();
  g.font = '600 11px "JetBrains Mono", ui-monospace, Menlo, monospace';
  const pw = Math.ceil(g.measureText(text).width) + 12, ph = 19;
  x = Math.max(4, Math.min((vp.width || 1e4) - pw - 4, x));
  y = Math.max(4, Math.min((vp.height || 1e4) - ph - 4, y));
  g.fillStyle = 'rgba(18,18,22,.88)';
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, pw, ph, 5); else g.rect(x, y, pw, ph);
  g.fill();
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(text, x + 6, y + ph / 2 + 0.5);
  g.restore();
}

const signed = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + -n : '0');

function drawMoveLabel(g, vp) {
  const G = gesture;
  if (!isMoveKind(G) || !G.moved) return;
  const [px, py] = vp.toScreen(G.lastFx, G.lastFy);
  drawLabel(g, vp, `${signed(G.dx)}, ${signed(G.dy)}`, px + 14, py + 16);
}

function drawFloatingBox(g, vp) {
  if (!floating || floating.doc !== state.doc) return;
  const [x, y] = floatPos(floating);
  const [sx, sy, sw, sh] = screenRect(vp, x, y, floating.w, floating.h);
  g.save();
  g.globalAlpha = 0.7;
  dashedBox(g, sx, sy, sw, sh);
  g.restore();
}

function drawModeBadge(g, vp) {
  if (gesture || !hoverInfo || !state.hover || hoverInfo.mode === 'replace') return;
  const glyph = { add: '+', subtract: '−', intersect: '×' }[hoverInfo.mode];
  if (!glyph) return;
  const [px, py] = vp.toScreen(hoverInfo.fx, hoverInfo.fy);
  const cx = px + 13, cy = py + 15;
  g.save();
  g.fillStyle = 'rgba(18,18,22,.88)';
  g.beginPath(); g.arc(cx, cy, 7, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff';
  g.font = '700 12px ui-sans-serif, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(glyph, cx, cy + 0.5);
  g.restore();
}

function rectOverlay(g, vp) {
  const G = gesture;
  if (G && G.kind === 'rect' && G.moved && G.cur) {
    const W = state.doc.width, H = state.doc.height;
    const x0 = Math.max(0, G.cur.x), y0 = Math.max(0, G.cur.y);
    const x1 = Math.min(W, G.cur.x + G.cur.w), y1 = Math.min(H, G.cur.y + G.cur.h);
    if (x1 > x0 && y1 > y0) {
      const [sx, sy, sw, sh] = screenRect(vp, x0, y0, x1 - x0, y1 - y0);
      if (G.mode !== 'replace') dashedBox(g, sx, sy, sw, sh);
      drawLabel(g, vp, `${x1 - x0} × ${y1 - y0}`, sx + sw + 6, sy + sh + 6);
    }
    return;
  }
  drawMoveLabel(g, vp);
  drawModeBadge(g, vp);
}

function lassoOverlay(g, vp) {
  const G = gesture;
  if (G && G.kind === 'lasso' && G.pts.length > 1) {
    const pts = G.pts.map(([x, y]) => vp.toScreen(x, y));
    g.save();
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineWidth = 3; g.stroke();
    g.strokeStyle = ACCENT; g.lineWidth = 1.5; g.stroke();
    const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
    g.beginPath(); g.moveTo(bx, by); g.lineTo(ax, ay);
    g.setLineDash([3, 4]); g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
    g.restore();
    return;
  }
  drawModeBadge(g, vp);
}

function moveOverlay(g, vp) {
  drawFloatingBox(g, vp);
  drawMoveLabel(g, vp);
}

// ------------------------------------------------------------------ context menu
function openContextMenu(e) {
  const n = e.native;
  const x = n && typeof n.clientX === 'number' ? n.clientX : 100, y = n && typeof n.clientY === 'number' ? n.clientY : 100;
  const item = (id) => {
    const c = commands.get(id);
    return c ? { label: c.label, run: () => runCommand(id), disabled: !isEnabled(id), shortcut: formatShortcut(c.shortcut) } : null;
  };
  const sep = { separator: true };
  const items = [
    item('edit.cut'), item('edit.copy'), item('edit.copyMerged'), item('edit.paste'), item('edit.delete'), sep,
    item('select.all'), item('select.none'), item('select.invert'), sep,
    item('image.flipH'), item('image.flipV'), item('image.rotateCW'), item('image.rotateCCW'), sep,
    item('image.cropToSelection'),
  ].filter(Boolean);
  setTimeout(() => contextMenu(x, y, items), 0);
}

// ------------------------------------------------------------------ selection commands
function setSel(sel) { setSelection(normalizeSel(sel)); }

function prepSelectionCommand() {
  if (gesture) cancelGesture();
  if (syncFloating()) commitFloating();
}

function selectAll() { prepSelectionCommand(); setSel(fullRegion()); }
function selectNone() { prepSelectionCommand(); if (state.selection) setSelection(null); }
function selectInvert() {
  prepSelectionCommand();
  const m = selToDocMask(state.selection);
  for (let i = 0; i < m.length; i++) m[i] ^= 1;
  setSelection(docMaskToSel(m));
}
function selectReselect() {
  prepSelectionCommand();
  const s = normalizeSel(lastSel);
  if (s) setSelection(s);
  else toast('No previous selection');
}
function morphSelection(arg, erode) {
  prepSelectionCommand();
  if (!state.selection) return;
  const n = Math.max(1, Math.min(64, Math.round(Number(arg) || 1)));
  const W = state.doc.width, H = state.doc.height;
  let m = selToDocMask(state.selection);
  for (let i = 0; i < n; i++) m = morphOnce(m, W, H, erode);
  const s = docMaskToSel(m);
  setSelection(s);
  if (!s) toast('Selection shrank to nothing');
}
function selectByColor(arg) {
  prepSelectionCommand();
  const d = state.doc, target = (typeof arg === 'number' ? arg : state.primary) >>> 0;
  const cel = getCelIfExists(d, d.activeLayer, d.activeFrame) || new Uint32Array(d.width * d.height);
  const m = new Uint8Array(cel.length);
  const tAlpha = target >>> 24;
  for (let i = 0; i < cel.length; i++) if (cel[i] === target || (!tAlpha && !(cel[i] >>> 24))) m[i] = 1;
  const s = docMaskToSel(m);
  if (!s) { toast('No pixels of the primary color on this layer'); return; }
  setSelection(s);
}
function selectLayerContent() {
  prepSelectionCommand();
  const d = state.doc;
  const cel = getCelIfExists(d, d.activeLayer, d.activeFrame);
  const m = new Uint8Array(d.width * d.height);
  if (cel) for (let i = 0; i < cel.length; i++) if (cel[i] >>> 24) m[i] = 1;
  const s = docMaskToSel(m);
  if (!s) { toast('This layer is empty in the current frame'); return; }
  setSelection(s);
}

// ------------------------------------------------------------------ clipboard
let clipboard = null;  // { w, h, x, y, pixels: Uint32Array, mask: Uint8Array | null }
let osDirty = true;    // the OS clipboard may hold something newer than our internal clipboard
let pasteToken = 0;
let lastPasteCmdAt = -1e9;

function clipFromFloating() {
  const f = floating, [x, y] = floatPos(f);
  return { w: f.w, h: f.h, x, y, pixels: f.pixels.slice(), mask: f.mask ? f.mask.slice() : null };
}

function clipFromDoc(merged) {
  const d = state.doc, sel = state.selection, region = sel || fullRegion();
  const src = merged ? compositeFrame(d.activeFrame)
    : getCelIfExists(d, d.activeLayer, d.activeFrame) || new Uint32Array(d.width * d.height);
  return { w: region.w, h: region.h, x: region.x, y: region.y, pixels: extractRegion(src, region), mask: region.mask ? region.mask.slice() : null };
}

function setClipboard(c, verb) {
  clipboard = c;
  osDirty = false;
  writeOsClipboard(c);
  toast(`${verb} ${c.w}×${c.h}`);
}

/** Best effort: put a PNG on the OS clipboard as well. Failures are silent. */
function writeOsClipboard(c) {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return;
    const canvas = pixelsToCanvas(c.pixels, c.w, c.h, 1);
    const blob = canvasToBlob(canvas);
    blob.catch(() => {});
    navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
  } catch { /* clipboard not available here */ }
}

function copy(merged) {
  if (gesture) cancelGesture();
  const c = !merged && syncFloating() ? clipFromFloating() : clipFromDoc(merged);
  setClipboard(c, merged ? 'Copied merged' : 'Copied');
}

function cut() {
  if (gesture) cancelGesture();
  if (syncFloating()) {
    const c = clipFromFloating();
    cancelFloating({ keepSelection: true });
    setClipboard(c, 'Cut');
    return;
  }
  if (!paint.canEditActive()) return;
  const c = clipFromDoc(false);
  const region = state.selection || fullRegion();
  history.beginPixels('Cut');
  clearRegion(getCel(), region);
  history.endPixels();
  setClipboard(c, 'Cut');
}

function deleteSelected() {
  if (gesture) cancelGesture();
  if (syncFloating()) { cancelFloating({ keepSelection: true }); return; }
  const sel = state.selection;
  if (!sel) return;
  if (!paint.canEditActive()) return;
  history.beginPixels('Delete');
  clearRegion(getCel(), sel);
  history.endPixels();
}

/** Visible part of the doc in cells (falls back to the whole doc). */
function visibleDocRect() {
  const d = state.doc, v = state.view;
  const r = { x0: 0, y0: 0, x1: d.width, y1: d.height };
  const stage = typeof document !== 'undefined' ? document.getElementById('stage') : null;
  if (stage && stage.clientWidth > 0 && stage.clientHeight > 0 && v.zoom > 0 && Number.isFinite(v.panX) && Number.isFinite(v.panY)) {
    const x0 = Math.max(0, Math.floor(-v.panX / v.zoom)), y0 = Math.max(0, Math.floor(-v.panY / v.zoom));
    const x1 = Math.min(d.width, Math.ceil((stage.clientWidth - v.panX) / v.zoom));
    const y1 = Math.min(d.height, Math.ceil((stage.clientHeight - v.panY) / v.zoom));
    if (x1 > x0 && y1 > y0) return { x0, y0, x1, y1 };
  }
  return r;
}

function pastePosition(w, h, ox, oy) {
  const d = state.doc, vis = visibleDocRect();
  if (ox != null && oy != null && ox < vis.x1 && ox + w > vis.x0 && oy < vis.y1 && oy + h > vis.y0) return { x: ox, y: oy };
  const place = (size, lo, hi, total) => {
    const p = Math.round((lo + hi) / 2 - size / 2);
    return size <= total ? Math.max(0, Math.min(total - size, p)) : Math.round((total - size) / 2);
  };
  return { x: place(w, vis.x0, vis.x1, d.width), y: place(h, vis.y0, vis.y1, d.height) };
}

function pasteInternal(newLayer) {
  const c = clipboard;
  if (!c) return false;
  const pos = pastePosition(c.w, c.h, c.x, c.y);
  return beginFloating({
    pixels: c.pixels.slice(), mask: c.mask ? c.mask.slice() : null, w: c.w, h: c.h, x: pos.x, y: pos.y,
    label: newLayer ? 'Paste as new layer' : 'Paste', newLayerName: newLayer ? 'Pasted' : null,
  });
}

function pasteImage(img, newLayer) {
  const d = state.doc;
  const w = Math.min(img.w, d.width), h = Math.min(img.h, d.height);
  if (!w || !h) return false;
  let pixels = img.pixels;
  if (w !== img.w || h !== img.h) {
    pixels = new Uint32Array(w * h);
    for (let j = 0; j < h; j++) pixels.set(img.pixels.subarray(j * img.w, j * img.w + w), j * w);
  }
  const pos = pastePosition(w, h, null, null);
  const ok = beginFloating({
    pixels, mask: null, w, h, x: pos.x, y: pos.y,
    label: newLayer ? 'Paste as new layer' : 'Paste image', newLayerName: newLayer ? 'Pasted image' : null,
  });
  if (ok && (img.iw > d.width || img.ih > d.height)) {
    toast(`The pasted image (${img.iw}×${img.ih}) is larger than the canvas — clipped to ${w}×${h}`, { type: 'warn', duration: 4000 });
  }
  return ok;
}

/** Decode an image blob into packed pixels (top-left 2048×2048 at most). */
async function decodeImage(blob) {
  let src, iw, ih;
  if (typeof createImageBitmap === 'function') {
    src = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    iw = src.width; ih = src.height;
  } else {
    const url = URL.createObjectURL(blob);
    try {
      src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('decode failed')); im.src = url; });
    } finally { URL.revokeObjectURL(url); }
    iw = src.naturalWidth; ih = src.naturalHeight;
  }
  if (!iw || !ih) throw new Error('empty image');
  const cw = Math.min(iw, 2048), ch = Math.min(ih, 2048);
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0);
  src.close?.();
  const px = new Uint32Array(g.getImageData(0, 0, cw, ch).data.buffer.slice(0));
  for (let i = 0; i < px.length; i++) if (!(px[i] >>> 24)) px[i] = 0;
  return { w: cw, h: ch, iw, ih, pixels: px };
}

/** Is a decoded OS image just our own copy coming back? (PNG round trip; tolerate premultiply rounding) */
function sameAsInternal(img) {
  const c = clipboard;
  if (!c || c.w !== img.iw || c.h !== img.ih || img.w !== c.w || img.h !== c.h) return false;
  const a = c.pixels, b = img.pixels;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b[i];
    if (p === q) continue;
    const pa = p >>> 24, qa = q >>> 24;
    if (!pa && !qa) continue;
    if (pa === 255 || qa === 255 || !pa || !qa || Math.abs(pa - qa) > 2) return false;
  }
  return true;
}

async function readOsImage() {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.read) return null;
    const items = await navigator.clipboard.read();
    for (const it of items) {
      const type = it.types.find((t) => t.startsWith('image/'));
      if (type) return await decodeImage(await it.getType(type));
    }
  } catch { /* permission denied / not available */ }
  return null;
}

function pasteCommand(newLayer) {
  if (!state.doc) return;
  lastPasteCmdAt = now();
  const token = ++pasteToken;
  if (clipboard && !osDirty) { pasteInternal(newLayer); return; }
  // The OS clipboard may hold something newer (the window lost focus since our last copy) — ask it first.
  readOsImage().then((img) => {
    if (token !== pasteToken) return;
    if (img && !(clipboard && sameAsInternal(img))) pasteImage(img, newLayer);
    else if (clipboard) pasteInternal(newLayer);
    else toast(img ? 'Nothing to paste' : 'Nothing to paste — copy a selection or an image first');
  });
}

/** DOM paste (browser menu, or any route that doesn't go through the Mod+V shortcut). */
function onDomPaste(ev) {
  if (!state.doc || isTyping(ev)) return;
  if (document.querySelector('#modal-root .dlg-backdrop')) return;
  if (now() - lastPasteCmdAt < 500) { ev.preventDefault(); return; } // the paste command already handled it
  const items = [...(ev.clipboardData?.items || [])];
  const fileItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
  const file = fileItem?.getAsFile() || [...(ev.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
  if (!file) {
    if (clipboard) { ev.preventDefault(); pasteInternal(false); }
    return;
  }
  ev.preventDefault();
  const token = ++pasteToken;
  decodeImage(file).then((img) => {
    if (token !== pasteToken) return;
    if (clipboard && sameAsInternal(img)) pasteInternal(false);
    else pasteImage(img, false);
  }, () => {
    if (token !== pasteToken) return;
    toast('Could not read the pasted image', { type: 'error' });
  });
}

// ------------------------------------------------------------------ image transforms
const XF_LABEL = {
  flipH: 'Flip horizontal', flipV: 'Flip vertical', rotateCW: 'Rotate 90° CW', rotateCCW: 'Rotate 90° CCW', rotate180: 'Rotate 180°',
};

function transformCommand(kind) {
  if (gesture) cancelGesture();
  if (syncFloating()) {
    const f = floating, t = transformBuffer(f.pixels, f.mask, f.w, f.h, kind);
    f.pixels = t.buf; f.mask = t.mask; f.w = t.w; f.h = t.h; // centre (cx, cy) stays put
    renderFloating();
    return;
  }
  const sel = state.selection;
  if (sel) transformSelection(kind, sel);
  else transformCanvas(kind);
}

function transformSelection(kind, sel0) {
  if (!paint.canEditActive()) return;
  const d = state.doc, label = XF_LABEL[kind];
  const c = lastXform && lastXform.sel === sel0 ? lastXform : { cx: sel0.x + sel0.w / 2, cy: sel0.y + sel0.h / 2 };
  history.beginPixels(label);
  const cel = getCel(d.activeLayer, d.activeFrame);
  const t = transformBuffer(extractRegion(cel, sel0), sel0.mask, sel0.w, sel0.h, kind);
  const nx = Math.floor(c.cx - t.w / 2), ny = Math.floor(c.cy - t.h / 2);
  clearRegion(cel, sel0);
  pasteBuffer(cel, t.buf, t.w, t.h, t.mask, nx, ny);
  const after = placeSel(t.mask, t.w, t.h, nx, ny);
  setSelection(after);
  lastXform = after ? { sel: after, cx: c.cx, cy: c.cy } : null;
  endOwnEdit(label, sel0, after);
}

/** Whole canvas: every layer and frame (rotating a non-square canvas swaps width and height). */
function transformCanvas(kind) {
  const d = state.doc, W = d.width, H = d.height;
  const nw = swapsDims(kind) ? H : W, nh = swapsDims(kind) ? W : H;
  history.structural(XF_LABEL[kind], () => {
    const doc = state.doc, map = srcMap(kind, W, H);
    for (const k of Object.keys(doc.cels)) {
      const cel = doc.cels[k];
      if (cel.length !== W * H) { delete doc.cels[k]; continue; }
      doc.cels[k] = transformCel(cel, W, H, nw, nh, map);
    }
    doc.width = nw; doc.height = nh;
  });
}

function cropDoc(label, x, y, w, h) {
  const d = state.doc, W = d.width, H = d.height;
  history.structural(label, () => {
    const doc = state.doc;
    for (const k of Object.keys(doc.cels)) {
      const cel = doc.cels[k];
      if (cel.length !== W * H) { delete doc.cels[k]; continue; }
      doc.cels[k] = transformCel(cel, W, H, w, h, (i, j) => [i + x, j + y]);
    }
    doc.width = w; doc.height = h;
  });
  if (state.selection) setSelection(null);
}

function cropToSelection() {
  if (gesture) cancelGesture();
  if (syncFloating()) commitFloating();
  const s = normalizeSel(state.selection);
  if (!s) return;
  if (isFullDoc(s)) { setSelection(null); return; }
  cropDoc('Crop to selection', s.x, s.y, s.w, s.h);
}

function trim() {
  if (gesture) cancelGesture();
  if (syncFloating()) commitFloating();
  const d = state.doc, W = d.width, H = d.height;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (const k in d.cels) {
    const cel = d.cels[k];
    if (cel.length !== W * H) continue;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let first = -1, last = -1;
      for (let x = 0; x < W; x++) if (cel[row + x] >>> 24) { if (first < 0) first = x; last = x; }
      if (first < 0) continue;
      if (first < x0) x0 = first;
      if (last > x1) x1 = last;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) { toast('Nothing to trim — the canvas is empty'); return; }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w === W && h === H) { toast('Nothing to trim'); return; }
  cropDoc('Trim', x0, y0, w, h);
}

/** Shift pixels by one cell with wrap-around: the whole active cel, or inside the selection's bounds. */
function shiftCommand(dx, dy, label) {
  if (gesture) cancelGesture();
  if (syncFloating()) commitFloating();
  if (!paint.canEditActive()) return;
  const d = state.doc, W = d.width, H = d.height, sel = state.selection;
  history.beginPixels(label);
  const cel = getCel(d.activeLayer, d.activeFrame);
  if (!sel) {
    const src = cel.slice();
    for (let y = 0; y < H; y++) {
      const ty = wrapI(y + dy, H) * W;
      for (let x = 0; x < W; x++) cel[ty + wrapI(x + dx, W)] = src[y * W + x];
    }
  } else {
    const src = extractRegion(cel, sel);
    for (let j = 0; j < sel.h; j++) {
      for (let i = 0; i < sel.w; i++) {
        if (sel.mask && !sel.mask[j * sel.w + i]) continue;
        const si = wrapI(i - dx, sel.w), sj = wrapI(j - dy, sel.h);
        cel[(sel.y + j) * W + sel.x + i] = !sel.mask || sel.mask[sj * sel.w + si] ? src[sj * sel.w + si] : 0;
      }
    }
  }
  history.endPixels();
}

// ------------------------------------------------------------------ registration
function registerTools() {
  registerTool({
    id: 'move', label: 'Move', icon: I.move, shortcut: 'V', group: 'select', order: 5, cursor: 'move',
    options: [{ key: 'cloneMode', label: 'Duplicate', type: 'toggle', default: false }],
    onDown: moveDown, onMove: moveMove, onUp: moveUp,
    onCancel: cancelGesture,
    onDeactivate: () => { if (syncFloating()) commitFloating(); },
    onKey: moveKey,
    drawOverlay: moveOverlay,
  });
  registerTool({
    id: 'select-rect', label: 'Rectangle select', icon: I.rect, shortcut: 'M', group: 'select', order: 10, cursor: 'crosshair',
    options: [MODE_OPTION],
    onDown: rectDown, onMove: rectMove, onUp: rectUp, onHover: hoverFor('select-rect'),
    onCancel: cancelGesture, onKey: selectKey, drawOverlay: rectOverlay,
  });
  registerTool({
    id: 'lasso', label: 'Lasso', icon: I.lasso, shortcut: 'Q', group: 'select', order: 20, cursor: 'crosshair',
    options: [MODE_OPTION],
    onDown: lassoDown, onMove: lassoMove, onUp: lassoUp, onHover: hoverFor('lasso'),
    onCancel: cancelGesture, onKey: selectKey, drawOverlay: lassoOverlay,
  });
  registerTool({
    id: 'magic-wand', label: 'Magic wand', icon: I.wand, shortcut: 'W', group: 'select', order: 30, cursor: 'crosshair',
    options: [
      MODE_OPTION,
      { key: 'tolerance', label: 'Tolerance', type: 'range', min: 0, max: 100, step: 1, default: 0 },
      { key: 'contiguous', label: 'Contiguous', type: 'toggle', default: true },
      { key: 'diagonal', label: 'Diagonal', type: 'toggle', default: false },
      { key: 'sample', label: 'Sample', type: 'select', default: 'layer', choices: [{ value: 'layer', label: 'Layer' }, { value: 'merged', label: 'Merged' }] },
    ],
    onDown: wandDown, onMove: () => {}, onUp: () => { gesture = null; }, onHover: hoverFor('magic-wand'),
    onCancel: cancelGesture, onKey: selectKey, drawOverlay: (g, vp) => drawModeBadge(g, vp),
  });
}

function registerCommands() {
  const hasSel = () => !!state.selection;
  const cmd = (def, menu, item) => { registerCommand(def); if (menu) addMenuItem(menu, { command: def.id, ...item }); };

  // Select menu
  cmd({ id: 'select.all', label: 'Select all', shortcut: 'Mod+A', icon: I.all, keywords: 'selection everything', run: selectAll }, 'select', { group: 'main', order: 10 });
  cmd({ id: 'select.none', label: 'Deselect', shortcut: 'Mod+D', keywords: 'selection clear drop none', enabled: () => hasSel() || !!floating, run: selectNone }, 'select', { group: 'main', order: 20 });
  cmd({ id: 'select.reselect', label: 'Reselect', shortcut: 'Mod+Shift+D', keywords: 'selection restore previous', enabled: () => !!lastSel, run: selectReselect }, 'select', { group: 'main', order: 30 });
  cmd({ id: 'select.invert', label: 'Invert selection', shortcut: 'Mod+Shift+I', keywords: 'selection inverse', run: selectInvert }, 'select', { group: 'main', order: 40 });
  cmd({ id: 'select.grow', label: 'Grow selection', keywords: 'selection expand dilate', enabled: hasSel, run: (n) => morphSelection(n, false) }, 'select', { group: 'modify', order: 10 });
  cmd({ id: 'select.shrink', label: 'Shrink selection', keywords: 'selection contract erode', enabled: hasSel, run: (n) => morphSelection(n, true) }, 'select', { group: 'modify', order: 20 });
  cmd({ id: 'select.byColor', label: 'Select primary color', keywords: 'selection by color colour same pixels', run: selectByColor }, 'select', { group: 'from', order: 10 });
  cmd({ id: 'select.layerContent', label: 'Select layer content', keywords: 'selection opaque pixels alpha non-transparent', run: selectLayerContent }, 'select', { group: 'from', order: 20 });

  // Edit menu
  cmd({ id: 'edit.cut', label: 'Cut', shortcut: 'Mod+X', icon: I.cut, keywords: 'clipboard', run: cut }, 'edit', { group: 'clipboard', order: 10 });
  cmd({ id: 'edit.copy', label: 'Copy', shortcut: 'Mod+C', icon: ICONS.copy, keywords: 'clipboard', run: () => copy(false) }, 'edit', { group: 'clipboard', order: 20 });
  cmd({ id: 'edit.copyMerged', label: 'Copy merged', shortcut: 'Mod+Shift+C', keywords: 'clipboard all layers visible', run: () => copy(true) }, 'edit', { group: 'clipboard', order: 30 });
  cmd({ id: 'edit.paste', label: 'Paste', shortcut: 'Mod+V', icon: I.paste, keywords: 'clipboard image', run: () => pasteCommand(false) }, 'edit', { group: 'clipboard', order: 40 });
  cmd({ id: 'edit.pasteNewLayer', label: 'Paste as new layer', shortcut: 'Mod+Shift+V', keywords: 'clipboard image layer', run: () => pasteCommand(true) }, 'edit', { group: 'clipboard', order: 50 });
  cmd({ id: 'edit.delete', label: 'Delete', shortcut: ['Delete', 'Backspace'], icon: ICONS.trash, keywords: 'clear erase selection pixels', enabled: () => hasSel() || !!floating, run: deleteSelected }, 'edit', { group: 'clipboard', order: 60 });

  // Image menu
  const xf = (kind, id, label, shortcut, icon, order) =>
    cmd({ id, label, shortcut, icon, keywords: 'transform selection canvas mirror rotate', run: () => transformCommand(kind) }, 'image', { group: 'transform', order });
  xf('flipH', 'image.flipH', 'Flip horizontal', 'Shift+H', I.flipH, 10);
  xf('flipV', 'image.flipV', 'Flip vertical', 'Shift+V', I.flipV, 20);
  xf('rotateCW', 'image.rotateCW', 'Rotate 90° clockwise', undefined, I.rotCW, 30);
  xf('rotateCCW', 'image.rotateCCW', 'Rotate 90° counter-clockwise', undefined, I.rotCCW, 40);
  xf('rotate180', 'image.rotate180', 'Rotate 180°', undefined, undefined, 50);
  cmd({ id: 'image.cropToSelection', label: 'Crop to selection', icon: I.crop, keywords: 'canvas size cut', enabled: hasSel, run: cropToSelection }, 'image', { group: 'transform', order: 60 });
  cmd({ id: 'image.trim', label: 'Trim', icon: I.trim, keywords: 'crop transparent empty border autocrop canvas', run: trim }, 'image', { group: 'transform', order: 70 });
  const sh = (id, label, shortcut, dx, dy, order) =>
    cmd({ id, label, shortcut, keywords: 'shift offset wrap tile pattern scroll', run: () => shiftCommand(dx, dy, label) }, 'image', { group: 'transform', order, submenu: 'Shift pixels' });
  sh('image.shiftLeft', 'Shift left', 'Shift+ArrowLeft', -1, 0, 80);
  sh('image.shiftRight', 'Shift right', 'Shift+ArrowRight', 1, 0, 81);
  sh('image.shiftUp', 'Shift up', 'Shift+ArrowUp', 0, -1, 82);
  sh('image.shiftDown', 'Shift down', 'Shift+ArrowDown', 0, 1, 83);
}

function resetState() {
  gesture = null; floating = null; lastXform = null;
  curSel = null; lastSel = null; hoverInfo = null;
  selRecs.length = 0;
  const l = history.list(); histU = l.undo; histR = l.redo;
}

let inited = false;
export function init() {
  if (inited) return;
  inited = true;
  registerTools();
  registerCommands();
  resetState();

  bus.on('history:changed', onHistoryChanged);
  bus.on('doc:new', resetState);
  bus.on('selection:changed', (sel) => {
    if (sel) curSel = sel;
    else if (curSel) { lastSel = curSel; curSel = null; }
  });
  const sync = () => { syncFloating(); };
  bus.on('layer:active', sync);
  bus.on('frame:active', sync);
  bus.on('pixels:changed', sync);
  bus.on('doc:changed', () => {
    syncFloating();
    // canvas resized by someone else: keep the selection inside the new bounds
    const s = state.selection;
    if (!s || !state.doc) return;
    const n = normalizeSel(s);
    if (!n || n.x !== s.x || n.y !== s.y || n.w !== s.w || n.h !== s.h) setSelection(n);
  });
  bus.on('tool:changed', () => { hoverInfo = null; });
  // one selection mode shared by the three selection tools
  bus.on('tooloptions:changed', ({ toolId, key, value }) => {
    if (key !== 'mode' || !SELECT_TOOLS.includes(toolId)) return;
    for (const t of SELECT_TOOLS) if (t !== toolId && getToolOption(t, 'mode') !== value) setToolOption(t, 'mode', value);
  });

  if (typeof window !== 'undefined') {
    document.addEventListener('paste', onDomPaste);
    window.addEventListener('blur', () => { osDirty = true; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) osDirty = true; });
  }
}

// Small read-only hooks (used by tests and other modules that want to know about the floating paste).
export const isFloating = () => !!syncFloating();
export const getClipboard = () => clipboard;
export { commitFloating, cancelFloating };
