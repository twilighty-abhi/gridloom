// Low-level painting API used by every tool. Handles bounds, wrap (tile mode),
// selection masking, brush footprint and symmetry so tools don't have to.
import { state, selectionAllows } from './state.js';
import { blendPixel } from './color.js';
import { activeLayer } from './doc.js';
import { toast } from './ui.js';

/** Wrap coordinates when tile mode is on; returns [x, y]. */
export function wrapXY(x, y) {
  if (!state.wrap) return [x, y];
  const { width: w, height: h } = state.doc;
  return [((x % w) + w) % w, ((y % h) + h) % h];
}

export const inBounds = (x, y) => x >= 0 && y >= 0 && x < state.doc.width && y < state.doc.height;

/** Can we write at (x,y)? (after wrap) — bounds + selection mask. */
export function canPaint(x, y) {
  return inBounds(x, y) && selectionAllows(x, y);
}

/** Returns true if the active layer is editable; otherwise shows a toast once and returns false. */
let lastWarn = 0;
export function canEditActive() {
  const l = activeLayer();
  if (!l) return false;
  if (l.locked || !l.visible) {
    const now = Date.now();
    if (now - lastWarn > 1500) { toast(l.locked ? 'Layer is locked' : 'Layer is hidden', { type: 'warn' }); lastWarn = now; }
    return false;
  }
  return true;
}

/** Read a pixel from a cel (wraps in tile mode; 0 out of bounds). */
export function getPixel(cel, x, y) {
  [x, y] = wrapXY(x, y);
  if (!inBounds(x, y)) return 0;
  return cel[y * state.doc.width + x];
}

/**
 * Write one pixel (no brush, no symmetry). mode: 'replace' (default) | 'blend' (alpha-composite over)
 * | 'erase'. Returns true if written.
 */
export function setPixel(cel, x, y, color, mode = 'replace') {
  [x, y] = wrapXY(x, y);
  if (!canPaint(x, y)) return false;
  const i = y * state.doc.width + x;
  if (mode === 'erase') cel[i] = 0;
  else if (mode === 'blend') cel[i] = blendPixel(cel[i], color >>> 0);
  else cel[i] = color >>> 0;
  return true;
}

// ---- brush footprints ----
const brushCache = new Map();
/** Offsets [[dx,dy],...] for a brush of size n and shape 'square'|'circle', centred on the cell. */
export function brushOffsets(size = state.brush.size, shape = state.brush.shape) {
  const key = size + shape;
  if (brushCache.has(key)) return brushCache.get(key);
  const pts = [];
  const r = size / 2;
  const o = Math.floor((size - 1) / 2); // top-left offset so odd sizes centre exactly
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (shape === 'circle' && size > 2) {
      const cx = x + 0.5 - r, cy = y + 0.5 - r;
      if (cx * cx + cy * cy > r * r) continue;
    }
    pts.push([x - o, y - o]);
  }
  brushCache.set(key, pts);
  return pts;
}

/** All symmetric copies of a point (including the point itself), per state.symmetry. */
export function mirrorPoints(x, y) {
  const { width: w, height: h } = state.doc;
  const pts = [[x, y]];
  if (state.symmetry.x) pts.push([w - 1 - x, y]);
  if (state.symmetry.y) pts.push([x, h - 1 - y]);
  if (state.symmetry.x && state.symmetry.y) pts.push([w - 1 - x, h - 1 - y]);
  return pts;
}

/**
 * Paint the brush footprint at (x,y) plus symmetric copies.
 * opts: { size, shape, symmetry (bool, default true), mode ('replace'|'blend'|'erase'), filter(x,y)->bool }
 * Returns number of pixels written.
 */
export function stamp(cel, x, y, color, opts = {}) {
  const size = opts.size ?? state.brush.size;
  const shape = opts.shape ?? state.brush.shape;
  const mode = opts.mode ?? 'replace';
  const centres = opts.symmetry === false ? [[x, y]] : mirrorPoints(x, y);
  const offs = brushOffsets(size, shape);
  let n = 0;
  const seen = centres.length > 1 || mode === 'blend' ? new Set() : null;
  for (const [cx, cy] of centres) {
    for (const [dx, dy] of offs) {
      let [px, py] = wrapXY(cx + dx, cy + dy);
      if (seen) { const k = py * 65536 + px; if (seen.has(k)) continue; seen.add(k); }
      if (opts.filter && !opts.filter(px, py)) continue;
      if (setPixel(cel, px, py, color, mode)) n++;
    }
  }
  return n;
}

/** Bresenham line points from (x0,y0) to (x1,y1) inclusive. */
export function linePoints(x0, y0, x1, y1) {
  const pts = [];
  x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    pts.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return pts;
}

/** Stamp the brush along a line (used for freehand strokes between pointer events). */
export function strokeLine(cel, x0, y0, x1, y1, color, opts = {}) {
  let n = 0;
  for (const [x, y] of linePoints(x0, y0, x1, y1)) n += stamp(cel, x, y, color, opts);
  return n;
}
