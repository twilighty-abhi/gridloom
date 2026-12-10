// Fill, gradient & eyedropper tools, plus colour commands (replace colour, fill selection, colour count).
// Owner: fill module. CSS prefix: fl-
import {
  state, bus, history, paint, requestRender,
  registerTool, registerCommand, addMenuItem, getToolOption,
  h, svgIcon, ICONS, openDialog, toast, rangeField, selectField,
  compositeFrame, getCel, getCelIfExists, activeLayer, activeFrame, activeCelKey, frameIndex, editCels,
  colorDistance, rgba, packedToHex, packedToCss, hexToPacked, lerpColor, luminance, nearestIndex,
  alphaOf, withAlpha, setPrimary, setSecondary, pushRecent,
} from '../core/index.js';

// ---------------------------------------------------------------------------------------------
// Icons (24x24, stroke = currentColor)
// ---------------------------------------------------------------------------------------------
const ICON_BUCKET = svgIcon(
  '<path d="M18.6 11.4 11.2 4l-7.4 7.4a1.9 1.9 0 0 0 0 2.7l5.3 5.3a1.9 1.9 0 0 0 2.7 0z"/>' +
  '<path d="M6.8 2.6 11.2 7"/><path d="M3.3 12.8h15.2"/>' +
  '<path d="M20.6 15.2c.7 1.2 1.6 2.1 1.6 3.1a1.6 1.6 0 0 1-3.2 0c0-1 .9-1.9 1.6-3.1z"/>');
const ICON_GRADIENT = svgIcon(
  '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/>' +
  '<path d="M16 3.5h2a2.5 2.5 0 0 1 2.5 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-2z" fill="currentColor" stroke="none"/>' +
  '<g fill="currentColor" stroke="none">' +
  '<rect x="13" y="5.5" width="2" height="2"/><rect x="13" y="9.5" width="2" height="2"/><rect x="13" y="13.5" width="2" height="2"/><rect x="13" y="17" width="2" height="2"/>' +
  '<rect x="10.5" y="7.5" width="2" height="2"/><rect x="10.5" y="15" width="2" height="2"/>' +
  '<rect x="7.5" y="11.5" width="2" height="2"/></g>');
const ICON_EYEDROPPER = svgIcon(
  '<path d="M13.6 7.4 16.8 4.2a2.2 2.2 0 0 1 3.1 3.1l-3.2 3.2"/>' +
  '<path d="M12.2 6 18 11.8"/>' +
  '<path d="M15.6 9.6 7.2 18l-3.1 1.6L5.7 16.5l8.4-8.4"/>');
const ICON_REPLACE = svgIcon('<circle cx="7" cy="7" r="3.5"/><circle cx="17" cy="17" r="3.5"/><path d="M14 4.5h2.5a3 3 0 0 1 3 3V10M17.5 8l2 2 2-2M10 19.5H7.5a3 3 0 0 1-3-3V14M6.5 16l-2-2-2 2"/>');

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------
const MAXD = colorDistance(0, rgba(255, 255, 255, 255)); // largest possible colorDistance
const fmt = (n) => Number(n).toLocaleString('en-US');
const colorFor = (e) => (e.color ?? (e.button === 2 ? state.secondary : state.primary)) >>> 0;
const normColor = (c) => (alphaOf(c) === 0 ? 0 : c >>> 0);

/** Wrap / bounds-check a cell coordinate. Returns [x, y] in the doc, or null. */
function docXY(x, y) {
  const d = state.doc;
  x |= 0; y |= 0;
  if (state.wrap) return [((x % d.width) + d.width) % d.width, ((y % d.height) + d.height) % d.height];
  if (x < 0 || y < 0 || x >= d.width || y >= d.height) return null;
  return [x, y];
}

/** (c) => bool: is c within `tolerance` (0..100) of target? Both-transparent always match. */
export function makeMatcher(target, tolerance = 0) {
  target >>>= 0;
  const tClear = (target >>> 24) === 0;
  if (!(tolerance > 0)) return (c) => c === target || (tClear && (c >>> 24) === 0);
  const thr = Math.min(1, tolerance / 100) * MAXD + 1e-9;
  // direct-mapped memo (fast even for images with hundreds of thousands of colours)
  const keys = new Uint32Array(1 << 14), vals = new Uint8Array(1 << 14); // 0 empty, 1 no, 2 yes
  return (c) => {
    if (c === target) return true;
    const k = Math.imul(c, 0x9e3779b1) >>> 18;
    if (vals[k] && keys[k] === c) return vals[k] === 2;
    const v = colorDistance(c, target) <= thr;
    keys[k] = c; vals[k] = v ? 2 : 1;
    return v;
  };
}

/** Full-doc Uint8Array of the current selection (1 = selected), or null when nothing is selected. */
function selectionMask(w, h) {
  const s = state.selection;
  if (!s) return null;
  const m = new Uint8Array(w * h);
  const x0 = Math.max(0, s.x), y0 = Math.max(0, s.y);
  const x1 = Math.min(w, s.x + s.w), y1 = Math.min(h, s.y + s.h);
  for (let y = y0; y < y1; y++) {
    const row = y * w, srow = (y - s.y) * s.w - s.x;
    if (!s.mask) m.fill(1, row + x0, row + x1);
    else for (let x = x0; x < x1; x++) if (s.mask[srow + x]) m[row + x] = 1;
  }
  return m;
}

/** Uint8Array: 1 where src matches target (within tolerance) and the selection allows. */
function buildMatch(src, target, tolerance, sel) {
  const n = src.length, m = new Uint8Array(n);
  target >>>= 0;
  if (!(tolerance > 0)) {
    if ((target >>> 24) === 0) { for (let i = 0; i < n; i++) if ((src[i] >>> 24) === 0) m[i] = 1; }
    else for (let i = 0; i < n; i++) if (src[i] === target) m[i] = 1;
  } else {
    const match = makeMatcher(target, tolerance);
    let last = -1, lastV = 0;
    for (let i = 0; i < n; i++) {
      const c = src[i];
      if (c !== last) { last = c; lastV = match(c) ? 1 : 0; }
      m[i] = lastV;
    }
  }
  if (sel) for (let i = 0; i < n; i++) m[i] &= sel[i];
  return m;
}

/**
 * Scanline flood fill over a match mask. m: Uint8Array (1 = fillable, cleared as visited).
 * Marks reached cells in `out`. diag = 8-connected; wrap = flows across the edges (tile mode).
 * Returns the number of cells filled.
 */
export function floodMask(m, w, h, sx, sy, out, { diag = false, wrap = false } = {}) {
  const seed = sy * w + sx;
  if (!m[seed]) return 0;
  const stack = [seed];
  const ext = diag ? 1 : 0;
  let count = 0;
  while (stack.length) {
    const p = stack.pop();
    if (!m[p]) continue;
    const y = (p / w) | 0, x = p - y * w, row = y * w;
    m[p] = 0; out[p] = 1; count++;
    // lx/rx are "unwrapped" (may go below 0 / past w-1 in wrap mode); a span never exceeds w cells.
    let lx = x, rx = x, len = 1;
    while (len < w) {
      let nx = lx - 1;
      if (nx < 0) { if (!wrap) break; }
      const wx = nx < 0 ? nx + w : nx, q = row + wx;
      if (!m[q]) break;
      m[q] = 0; out[q] = 1; count++; lx = nx; len++;
    }
    while (len < w) {
      const nx = rx + 1;
      if (nx >= w && !wrap) break;
      const wx = nx >= w ? nx - w : nx, q = row + wx;
      if (!m[q]) break;
      m[q] = 0; out[q] = 1; count++; rx = nx; len++;
    }
    for (let dy = -1; dy <= 1; dy += 2) {
      let ny = y + dy;
      if (ny < 0 || ny >= h) { if (!wrap) continue; ny = (ny + h) % h; }
      const nrow = ny * w;
      let a = lx - ext, b = rx + ext;
      if (!wrap) { if (a < 0) a = 0; if (b > w - 1) b = w - 1; }
      else if (b - a + 1 > w) b = a + w - 1;
      let inRun = false;
      for (let ux = a; ux <= b; ux++) {
        const wx = ux < 0 ? ux + w : ux >= w ? ux - w : ux;
        const q = nrow + wx;
        if (m[q]) { if (!inRun) { stack.push(q); inRun = true; } }
        else inRun = false;
      }
    }
  }
  return count;
}

/** Indices (Int32Array) of set cells in a mask. */
function indicesOf(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  const out = new Int32Array(n);
  for (let i = 0, k = 0; i < mask.length; i++) if (mask[i]) out[k++] = i;
  return out;
}

/** Lazily created element used to resolve theme colours (light-dark()) for canvas drawing. */
let probe = null;
function themeColors() {
  if (!probe || !probe.isConnected) {
    probe = h('div', { class: 'fl-probe', 'aria-hidden': 'true' });
    document.body.append(probe);
  }
  const cs = getComputedStyle(probe);
  return { ink: cs.color, surface: cs.backgroundColor, border: cs.borderTopColor, ink2: cs.textDecorationColor, accent: cs.caretColor };
}

// ---------------------------------------------------------------------------------------------
// 1. Paint bucket
// ---------------------------------------------------------------------------------------------
/**
 * Compute the bucket region for a click at doc cell (x, y). Returns Uint8Array mask or null.
 * opts: { contiguous, tolerance, sample, diagonal, symmetry=true }
 */
function bucketRegion(x, y, opts) {
  const d = state.doc, w = d.width, h = d.height;
  const src = opts.sample === 'merged' ? compositeFrame(d.activeFrame) : getCel();
  const sel = selectionMask(w, h);
  const region = new Uint8Array(w * h);
  const seeds = opts.symmetry === false ? [[x, y]] : paint.mirrorPoints(x, y);
  const done = new Set();
  let any = false;
  for (const [mx, my] of seeds) {
    if (mx < 0 || my < 0 || mx >= w || my >= h) continue;
    const i = my * w + mx;
    if (done.has(i) || (sel && !sel[i])) continue;
    done.add(i);
    const m = buildMatch(src, src[i], opts.tolerance, sel);
    if (opts.contiguous) floodMask(m, w, h, mx, my, region, { diag: opts.diagonal, wrap: state.wrap });
    else for (let k = 0; k < m.length; k++) region[k] |= m[k];
    any = true;
  }
  return any ? region : null;
}

// Touch fills on pointer-up so that a second finger starting a pinch (-> onCancel) never fills by accident.
let bucketPending = null;

function bucketDown(e) {
  bucketPending = null;
  if (!state.doc || !paint.canEditActive()) return;
  if (e.pointerType === 'touch') { bucketPending = { e, doc: state.doc }; return; }
  bucketFill(e);
}

function bucketUp() {
  const p = bucketPending;
  bucketPending = null;
  if (p && p.doc === state.doc) bucketFill(p.e);
}

function bucketCancel() { bucketPending = null; }

function bucketFill(e) {
  if (!paint.canEditActive()) return;
  const p = docXY(e.x, e.y);
  if (!p) return;
  const opts = {
    contiguous: getToolOption('bucket', 'contiguous') !== false,
    tolerance: Number(getToolOption('bucket', 'tolerance')) || 0,
    sample: getToolOption('bucket', 'sample'),
    diagonal: !!getToolOption('bucket', 'diagonal'),
  };
  const region = bucketRegion(p[0], p[1], opts);
  if (!region) return;
  const color = normColor(colorFor(e));
  history.pixels('Fill', () => {
    const cel = getCel();
    for (let i = 0; i < region.length; i++) if (region[i]) cel[i] = color;
  });
  if (e.button !== 2 && color) pushRecent(color);
}

// ---------------------------------------------------------------------------------------------
// 2. Gradient
// ---------------------------------------------------------------------------------------------
const bayerCache = new Map();
/** Ordered-dither threshold matrix n x n (n = 2,4,8) as Float32Array of (v + 0.5) / n². */
export function bayerMatrix(n) {
  if (bayerCache.has(n)) return bayerCache.get(n);
  let m = [0], s = 1;
  while (s < n) {
    const s2 = s * 2, next = new Array(s2 * s2);
    for (let y = 0; y < s2; y++) for (let x = 0; x < s2; x++) {
      const base = 4 * m[(y % s) * s + (x % s)];
      const q = y < s ? (x < s ? 0 : 2) : (x < s ? 3 : 1);
      next[y * s2 + x] = base + q;
    }
    m = next; s = s2;
  }
  const out = { n, t: Float32Array.from(m, (v) => (v + 0.5) / (n * n)) };
  bayerCache.set(n, out);
  return out;
}

/** Lerp that treats fully transparent ends as "this colour at alpha 0" (no dark fringes). */
function lerpClean(a, b, t) {
  if (alphaOf(a) === 0 && alphaOf(b) === 0) return 0;
  if (alphaOf(a) === 0) a = withAlpha(b, 0);
  else if (alphaOf(b) === 0) b = withAlpha(a, 0);
  return normColor(lerpColor(a, b, t));
}

/** Palette ramp from c0's nearest palette entry to c1's, through entries sorted by luminance. */
function paletteRamp(c0, c1, palette) {
  const pal = [...new Set((palette || []).map((c) => c >>> 0))];
  if (!pal.length) return null;
  const a = pal[nearestIndex(c0, pal)], b = pal[nearestIndex(c1, pal)];
  if (a === b) return [a];
  const la = luminance(a), lb = luminance(b);
  const lo = Math.min(la, lb), hi = Math.max(la, lb);
  const mid = pal.filter((c) => c !== a && c !== b && alphaOf(c) > 0 && luminance(c) >= lo && luminance(c) <= hi);
  mid.sort((p, q) => (la <= lb ? luminance(p) - luminance(q) : luminance(q) - luminance(p)));
  return [a, ...mid, b];
}

/** The discrete colours (levels) of a gradient. */
function gradientLevels(c0, c1, steps, paletteMode) {
  steps = Math.max(2, Math.min(16, Math.round(steps) || 8));
  if (paletteMode) {
    const ramp = paletteRamp(c0, c1, state.doc.palette);
    if (ramp) {
      if (ramp.length <= steps) return ramp.map(normColor);
      const out = [];
      for (let k = 0; k < steps; k++) {
        const c = ramp[Math.round((k * (ramp.length - 1)) / (steps - 1))];
        if (out.at(-1) !== c) out.push(c);
      }
      return out.map(normColor);
    }
  }
  const out = [];
  for (let k = 0; k < steps; k++) out.push(lerpClean(c0, c1, k / (steps - 1)));
  return out;
}

let grad = null; // in-progress gradient drag

function gradValid() {
  return grad && state.doc === grad.doc && history.isPending() && activeCelKey() === grad.key;
}

function gradEnd(e) {
  let ex = e.fx ?? e.x + 0.5, ey = e.fy ?? e.y + 0.5;
  if (e.shift) {
    const dx = ex - grad.sx, dy = ey - grad.sy;
    const step = Math.PI / 4, a = Math.round(Math.atan2(dy, dx) / step) * step, l = Math.hypot(dx, dy);
    ex = grad.sx + Math.cos(a) * l; ey = grad.sy + Math.sin(a) * l;
  }
  grad.ex = ex; grad.ey = ey;
  grad.moved = Math.hypot(ex - grad.sx, ey - grad.sy) >= 0.5;
}

function renderGradient() {
  const { sx, sy, ex, ey, idx, levels, shape, dither } = grad;
  const w = state.doc.width, cel = getCel();
  const L = levels.length;
  const dx = ex - sx, dy = ey - sy, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
  if (len < 1e-6) return;
  const B = dither && L > 1 ? bayerMatrix(dither) : null;
  const bn = B ? B.n - 1 : 0, bs = B ? Math.log2(B.n) : 0, bt = B ? B.t : null;
  const ux = dx / len, uy = dy / len;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const y = (i / w) | 0, x = i - y * w;
    const px = x + 0.5 - sx, py = y + 0.5 - sy;
    let t;
    if (shape === 'radial') t = Math.sqrt(px * px + py * py) / len;
    else if (shape === 'diamond') t = (Math.abs(px * ux + py * uy) + Math.abs(px * uy - py * ux)) / len;
    else t = (px * dx + py * dy) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    let li;
    if (B) {
      const f = t * (L - 1);
      li = Math.floor(f);
      if (f - li > bt[((y & bn) << bs) + (x & bn)]) li++;
      if (li > L - 1) li = L - 1;
    } else {
      li = Math.floor(t * L);
      if (li > L - 1) li = L - 1;
    }
    cel[i] = levels[li];
  }
}

function gradientDown(e) {
  if (!state.doc || !paint.canEditActive()) return;
  const d = state.doc, w = d.width, h = d.height, n = w * h;
  let idx;
  const sel = selectionMask(w, h);
  if (sel) idx = indicesOf(sel);
  else {
    const p = docXY(e.x, e.y);
    if (!p) { idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = i; } // dragged from outside: whole cel
    else {
      const src = getToolOption('gradient', 'sample') === 'merged' ? compositeFrame(d.activeFrame) : getCel();
      const m = buildMatch(src, src[p[1] * w + p[0]], 0, null);
      const region = new Uint8Array(n);
      floodMask(m, w, h, p[0], p[1], region, { wrap: state.wrap });
      idx = indicesOf(region);
    }
  }
  if (!idx.length) { toast('Selection is empty', { type: 'warn' }); return; }
  const c0 = colorFor(e), c1 = (e.button === 2 ? state.primary : state.secondary) >>> 0;
  const fx = e.fx ?? e.x + 0.5, fy = e.fy ?? e.y + 0.5;
  const ditherOpt = getToolOption('gradient', 'dither');
  history.beginPixels('Gradient');
  grad = {
    doc: d, key: activeCelKey(), idx, sx: fx, sy: fy, ex: fx, ey: fy, moved: false, c0, c1,
    shape: getToolOption('gradient', 'shape') || 'linear',
    dither: { bayer2: 2, bayer4: 4, bayer8: 8 }[ditherOpt] || 0,
    levels: gradientLevels(c0, c1, Number(getToolOption('gradient', 'steps')), !!getToolOption('gradient', 'paletteMode')),
  };
  requestRender();
}

function gradientMove(e) {
  if (!grad) return;
  if (!gradValid()) { grad = null; requestRender(); return; }
  gradEnd(e);
  history.revertPending();
  if (grad.moved) renderGradient();
  requestRender();
}

function gradientUp(e) {
  if (!grad) return;
  if (!gradValid()) { grad = null; requestRender(); return; }
  if (e) gradEnd(e);
  history.revertPending();
  if (grad.moved) { renderGradient(); history.endPixels(); }
  else history.cancelPixels();
  grad = null;
  requestRender();
}

function gradientCancel() {
  if (!grad) return;
  if (gradValid()) history.cancelPixels();
  grad = null;
  requestRender();
}

function drawHandle(g, x, y, color) {
  g.beginPath(); g.arc(x, y, 8.5, 0, Math.PI * 2);
  g.fillStyle = 'rgba(0,0,0,.55)'; g.fill();
  g.beginPath(); g.arc(x, y, 7.5, 0, Math.PI * 2);
  g.fillStyle = '#fff'; g.fill();
  g.save();
  g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.clip();
  if (alphaOf(color) < 255) {
    g.fillStyle = '#fff'; g.fillRect(x - 6, y - 6, 12, 12);
    g.fillStyle = '#c8c8cc'; g.fillRect(x - 6, y - 6, 6, 6); g.fillRect(x, y, 6, 6);
  }
  g.fillStyle = packedToCss(color); g.fillRect(x - 6, y - 6, 12, 12);
  g.restore();
  g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2);
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 1; g.stroke();
}

function gradientOverlay(g, vp) {
  if (!grad || !gradValid()) return;
  const [ax, ay] = vp.toScreen(grad.sx, grad.sy), [bx, by] = vp.toScreen(grad.ex, grad.ey);
  const len = Math.hypot(bx - ax, by - ay);
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  const path = (fn) => {
    g.beginPath(); fn();
    g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 3; g.setLineDash([]); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = 1.25; g.stroke();
  };
  if (grad.moved && len > 1) {
    const ux = (bx - ax) / len, uy = (by - ay) / len;
    // shape extent guide (dashed)
    g.beginPath();
    if (grad.shape === 'radial') g.arc(ax, ay, len, 0, Math.PI * 2);
    else if (grad.shape === 'diamond') {
      g.moveTo(ax + ux * len, ay + uy * len); g.lineTo(ax - uy * len, ay + ux * len);
      g.lineTo(ax - ux * len, ay - uy * len); g.lineTo(ax + uy * len, ay - ux * len); g.closePath();
    } else {
      const k = 12;
      g.moveTo(ax - uy * k, ay + ux * k); g.lineTo(ax + uy * k, ay - ux * k);
      g.moveTo(bx - uy * k, by + ux * k); g.lineTo(bx + uy * k, by - ux * k);
    }
    g.setLineDash([4, 4]); g.lineWidth = 1;
    g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke();
    g.lineDashOffset = 4; g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke();
    g.setLineDash([]); g.lineDashOffset = 0;
    path(() => { g.moveTo(ax, ay); g.lineTo(bx, by); });
  }
  drawHandle(g, ax, ay, grad.c0);
  if (grad.moved) drawHandle(g, bx, by, grad.c1);
  g.restore();
}

// ---------------------------------------------------------------------------------------------
// 3. Eyedropper
// ---------------------------------------------------------------------------------------------
let eye = null; // { doc, src, sample, button, x, y, fx, fy, picked, orig, pointerType }

function eyeSample(x, y) {
  const p = docXY(x, y);
  if (!p) return null;
  return eye.src ? eye.src[p[1] * eye.doc.width + p[0]] >>> 0 : 0;
}

function eyePick(e) {
  eye.x = e.x | 0; eye.y = e.y | 0;
  eye.fx = e.fx ?? e.x + 0.5; eye.fy = e.fy ?? e.y + 0.5;
  let c = eyeSample(e.x, e.y);
  if (c == null) { requestRender(); return; }
  if (alphaOf(c) === 0) {
    if (eye.sample !== 'layer') { requestRender(); return; } // merged: empty picks nothing
    c = 0;
  }
  if (eye.button === 2) { if (state.secondary !== c) setSecondary(c); }
  else if (state.primary !== c) setPrimary(c, { recent: false });
  eye.picked = c;
  requestRender();
}

function eyeDown(e) {
  if (!state.doc) return;
  const d = state.doc;
  const sample = getToolOption('eyedropper', 'sample') === 'layer' ? 'layer' : 'merged';
  const src = sample === 'layer' ? getCelIfExists(d, d.activeLayer, d.activeFrame) : compositeFrame(d.activeFrame);
  eye = {
    doc: d, src, sample, button: e.button === 2 ? 2 : 0, picked: null, pointerType: e.pointerType || 'mouse',
    orig: { primary: state.primary, secondary: state.secondary }, theme: themeColors(),
  };
  eyePick(e);
}

function eyeMove(e) {
  if (!eye) return;
  if (state.doc !== eye.doc) { eye = null; requestRender(); return; }
  eyePick(e);
}

function eyeUp(e) {
  if (!eye) return;
  if (state.doc === eye.doc && e) eyePick(e);
  if (eye.button !== 2 && eye.picked) pushRecent(eye.picked);
  eye = null;
  requestRender();
}

function eyeCancel() {
  if (!eye) return;
  const { orig, button } = eye;
  eye = null;
  if (button === 2) { if (state.secondary !== orig.secondary) setSecondary(orig.secondary); }
  else if (state.primary !== orig.primary) setPrimary(orig.primary, { recent: false });
  requestRender();
}

function checkerCell(g, x, y, s) {
  const q = s / 2;
  g.fillStyle = '#f2f2f4'; g.fillRect(x, y, s, s);
  g.fillStyle = '#cfcfd4'; g.fillRect(x, y, q, q); g.fillRect(x + q, y + q, s - q, s - q);
}

function eyeOverlay(g, vp) {
  if (!eye || state.doc !== eye.doc) return;
  const N = 9, CS = 12, PAD = 6, FOOT = 24, R = 4;
  const grid = N * CS, bw = grid + PAD * 2, bh = grid + PAD * 2 + FOOT;
  const [px, py] = vp.toScreen(eye.fx, eye.fy);
  const touch = eye.pointerType === 'touch' || eye.pointerType === 'pen';
  const gap = touch ? 44 : 18;
  let x0 = px + gap, y0 = py - bh - gap;
  if (x0 + bw > vp.width - 4) x0 = px - gap - bw;
  if (y0 < 4) y0 = touch ? py + gap + 24 : py + gap;
  x0 = Math.round(Math.max(4, Math.min(vp.width - bw - 4, x0)));
  y0 = Math.round(Math.max(4, Math.min(vp.height - bh - 4, y0)));
  const T = eye.theme;
  g.save();
  // panel
  g.shadowColor = 'rgba(0,0,0,.28)'; g.shadowBlur = 14; g.shadowOffsetY = 4;
  g.beginPath(); g.roundRect(x0, y0, bw, bh, 8); g.fillStyle = T.surface; g.fill();
  g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
  g.lineWidth = 1; g.strokeStyle = T.border;
  g.beginPath(); g.roundRect(x0 + 0.5, y0 + 0.5, bw - 1, bh - 1, 8); g.stroke();
  // magnified cells
  const gx = x0 + PAD, gy = y0 + PAD;
  g.save();
  g.beginPath(); g.roundRect(gx, gy, grid, grid, R); g.clip();
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const cx = gx + i * CS, cy = gy + j * CS;
    const c = eyeSample(eye.x + i - 4, eye.y + j - 4);
    if (c == null) {
      g.fillStyle = T.border; g.fillRect(cx, cy, CS, CS);
      g.strokeStyle = T.surface; g.lineWidth = 1;
      g.beginPath(); g.moveTo(cx, cy + CS); g.lineTo(cx + CS, cy); g.stroke();
      continue;
    }
    if (alphaOf(c) < 255) checkerCell(g, cx, cy, CS);
    if (alphaOf(c) > 0) { g.fillStyle = packedToCss(c); g.fillRect(cx, cy, CS, CS); }
  }
  // faint cell grid
  g.strokeStyle = 'rgba(127,127,127,.22)'; g.lineWidth = 1;
  g.beginPath();
  for (let k = 1; k < N; k++) {
    g.moveTo(gx + k * CS + 0.5, gy); g.lineTo(gx + k * CS + 0.5, gy + grid);
    g.moveTo(gx, gy + k * CS + 0.5); g.lineTo(gx + grid, gy + k * CS + 0.5);
  }
  g.stroke();
  g.restore();
  g.strokeStyle = T.border; g.lineWidth = 1;
  g.beginPath(); g.roundRect(gx - 0.5, gy - 0.5, grid + 1, grid + 1, R); g.stroke();
  // centre cell outline (dark + light ring)
  const ccx = gx + 4 * CS, ccy = gy + 4 * CS;
  g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeRect(ccx - 0.5, ccy - 0.5, CS + 1, CS + 1);
  g.strokeStyle = '#fff'; g.lineWidth = 1; g.strokeRect(ccx - 0.5, ccy - 0.5, CS + 1, CS + 1);
  // footer: swatch + hex + coords
  const cur = eyeSample(eye.x, eye.y);
  const fy = y0 + PAD + grid + 6, sw = 14;
  const sx = x0 + PAD;
  if (cur != null && alphaOf(cur) < 255) checkerCell(g, sx, fy, sw);
  else if (cur == null) { g.fillStyle = T.border; g.fillRect(sx, fy, sw, sw); }
  if (cur != null && alphaOf(cur) > 0) { g.fillStyle = packedToCss(cur); g.fillRect(sx, fy, sw, sw); }
  g.strokeStyle = T.border; g.strokeRect(sx + 0.5, fy + 0.5, sw - 1, sw - 1);
  let label;
  if (cur == null) label = 'outside';
  else if (alphaOf(cur) === 0) label = eye.sample === 'layer' ? 'transparent' : 'empty';
  else label = packedToHex(cur).toUpperCase();
  g.font = '500 11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  g.textBaseline = 'middle'; g.textAlign = 'left';
  g.fillStyle = T.ink;
  const tx = sx + sw + 6, ty = Math.round(fy + sw / 2) + 0.5;
  g.fillText(label, tx, ty);
  if (cur != null) {
    const p = docXY(eye.x, eye.y), coords = `${p[0]},${p[1]}`;
    if (tx + g.measureText(label).width + 8 + g.measureText(coords).width <= x0 + bw - PAD) {
      g.textAlign = 'right'; g.fillStyle = T.ink2;
      g.fillText(coords, x0 + bw - PAD, ty);
    }
  }
  g.restore();
}

// ---------------------------------------------------------------------------------------------
// Commands: fill selection
// ---------------------------------------------------------------------------------------------
function fillSelectionWith(color, label) {
  if (!state.doc || !paint.canEditActive()) return false;
  const d = state.doc;
  const sel = selectionMask(d.width, d.height);
  color = normColor(color);
  if (sel && !sel.some((v) => v)) { toast('Selection is outside the canvas', { type: 'warn' }); return false; }
  return history.pixels(label, () => {
    const cel = getCel();
    if (!sel) cel.fill(color);
    else for (let i = 0; i < cel.length; i++) if (sel[i]) cel[i] = color;
  });
}

// ---------------------------------------------------------------------------------------------
// Commands: replace colour dialog
// ---------------------------------------------------------------------------------------------
const SCOPES = [
  { value: 'cel', label: 'This cel' },
  { value: 'layer', label: 'This layer, all frames' },
  { value: 'frame', label: 'All layers, this frame' },
  { value: 'all', label: 'Everything' },
];

function scopeTargets(scope) {
  const d = state.doc;
  const layers = scope === 'cel' || scope === 'layer' ? [activeLayer()] : d.layers;
  const frames = scope === 'cel' || scope === 'frame' ? [activeFrame()] : d.frames;
  const targets = [];
  let locked = 0;
  for (const l of layers) {
    if (l.locked) { locked++; continue; }
    for (const f of frames) targets.push([l, f]);
  }
  return { targets, locked };
}

function countMatches(find, tol, scope) {
  const d = state.doc, n = d.width * d.height;
  const sel = selectionMask(d.width, d.height);
  const selCount = sel ? sel.reduce((a, v) => a + v, 0) : n;
  const match = makeMatcher(find, tol);
  const { targets, locked } = scopeTargets(scope);
  let px = 0, cels = 0;
  for (const [l, f] of targets) {
    const c = getCelIfExists(d, l.id, f.id);
    let k = 0;
    if (!c) k = match(0) ? selCount : 0;
    else if (sel) { for (let i = 0; i < n; i++) if (sel[i] && match(c[i])) k++; }
    else for (let i = 0; i < n; i++) if (match(c[i])) k++;
    if (k) { px += k; cels++; }
  }
  return { px, cels, locked, total: targets.length, selection: !!sel };
}

/** Colour input: swatch (opens the native picker) + hex text field. */
function colorControl(label, value, onChange, { autofocus = false } = {}) {
  const fill = h('i');
  const picker = h('input', { type: 'color', class: 'fl-native', 'aria-label': `${label}: pick color`, tabindex: '-1' });
  const sw = h('label', { class: 'swatch fl-swatch', title: 'Choose color' }, fill, picker);
  const hex = h('input', { class: 'input fl-hex', spellcheck: 'false', autocomplete: 'off', maxlength: '9', autofocus, 'aria-label': `${label} (hex)` });
  let cur = value >>> 0;
  function set(c, fromText = false) {
    cur = c >>> 0;
    fill.style.background = packedToCss(cur);
    picker.value = packedToHex(withAlpha(cur, 255)).slice(0, 7);
    if (!fromText) hex.value = packedToHex(cur);
    hex.classList.remove('fl-invalid');
  }
  hex.addEventListener('input', () => {
    const c = hexToPacked(hex.value);
    if (c == null) { hex.classList.add('fl-invalid'); return; }
    set(c, true); onChange(cur);
  });
  hex.addEventListener('blur', () => set(cur));
  picker.addEventListener('input', () => {
    const c = hexToPacked(picker.value);
    if (c == null) return;
    set(withAlpha(c, alphaOf(cur) || 255)); onChange(cur);
  });
  set(cur);
  const el = h('div', { class: 'fl-colorctl' },
    h('span', { class: 'field-label' }, label),
    h('div', { class: 'fl-colorrow' }, sw, hex));
  return { el, set };
}

/** Most-used colours of the active cel (for quick picking), sorted by count. */
function celColors(limit = 24) {
  const d = state.doc;
  const c = getCelIfExists(d, d.activeLayer, d.activeFrame);
  if (!c) return [];
  const counts = new Map();
  let last = -1, run = 0;
  for (let i = 0; i <= c.length; i++) {
    const v = i < c.length ? c[i] : -2;
    if (v === last) { run++; continue; }
    if (run && alphaOf(last) > 0) counts.set(last, (counts.get(last) || 0) + run);
    last = v; run = 1;
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([col]) => col >>> 0);
}

function openReplaceColor() {
  if (!state.doc) return;
  let find = state.primary >>> 0, repl = state.secondary >>> 0, tol = 0, scope = 'cel';
  let counted = null, raf = 0;
  const findCtl = colorControl('Find', find, (c) => { find = c; schedule(); }, { autofocus: true });
  const replCtl = colorControl('Replace with', repl, (c) => { repl = c; schedule(); });
  const swapBtn = h('button', {
    class: 'icon-btn fl-swap', type: 'button', title: 'Swap colors', 'aria-label': 'Swap find and replace colors', html: ICONS.swap,
    on: { click: () => { [find, repl] = [repl, find]; findCtl.set(find); replCtl.set(repl); schedule(); } },
  });
  const tolF = rangeField({ label: 'Tolerance', min: 0, max: 100, step: 1, value: tol, unit: '%', onInput: (v) => { tol = v; schedule(); } });
  const scopeF = selectField({ label: 'Scope', options: SCOPES, value: scope, onChange: (v) => { scope = v; schedule(); } });
  const countNum = h('b', {}, '–');
  const countSub = h('span', { class: 'fl-count-sub' });
  const countEl = h('div', { class: 'fl-count', 'aria-live': 'polite' }, h('span', { class: 'fl-count-main' }, countNum, ' matching pixels'), countSub);
  const noteEl = h('div', { class: 'fl-note' });

  const used = celColors();
  const chips = used.length ? h('div', { class: 'fl-used' },
    h('span', { class: 'field-label' }, 'In this cel'),
    h('div', { class: 'fl-chips' }, used.map((c) => h('button', {
      class: 'swatch fl-chip', type: 'button', title: `${packedToHex(c)} — click: find · shift-click: replace with`,
      'aria-label': `Use ${packedToHex(c)}`,
      on: { click: (ev) => {
        if (ev.shiftKey) { repl = c; replCtl.set(c); } else { find = c; findCtl.set(c); }
        schedule();
      } },
    }, h('i', { style: { background: packedToCss(c) } }))))) : null;

  function update() {
    raf = 0;
    if (!state.doc) return;
    counted = countMatches(find, tol, scope);
    countNum.textContent = fmt(counted.px);
    countEl.classList.toggle('fl-zero', counted.px === 0);
    countSub.textContent = counted.total
      ? `${fmt(counted.cels)} of ${fmt(counted.total)} cel${counted.total === 1 ? '' : 's'}`
      : 'no editable cels';
    const notes = [];
    if (counted.selection) notes.push('Limited to the current selection.');
    if (counted.locked) notes.push(`${counted.locked} locked layer${counted.locked === 1 ? '' : 's'} skipped.`);
    if (find === repl || (alphaOf(find) === 0 && alphaOf(repl) === 0)) notes.push('Find and replace colors are identical.');
    noteEl.textContent = notes.join(' ');
    noteEl.hidden = !notes.length;
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(update); } // raf === -1 once closed

  function apply() {
    if (raf > 0) { cancelAnimationFrame(raf); update(); }
    if (!counted.total) { toast(counted.locked ? 'All target layers are locked' : 'Nothing to edit', { type: 'warn' }); return false; }
    if (!counted.px) { toast('No matching pixels', { type: 'warn' }); return false; }
    const d = state.doc;
    const sel = selectionMask(d.width, d.height);
    const match = makeMatcher(find, tol);
    const to = normColor(repl);
    const changed = editCels('Replace color', scope, (cel) => {
      for (let i = 0; i < cel.length; i++) if ((!sel || sel[i]) && match(cel[i])) cel[i] = to;
    });
    toast(changed ? `Replaced ${fmt(counted.px)} pixel${counted.px === 1 ? '' : 's'}` : 'Nothing changed', { type: changed ? 'success' : 'info' });
    return true;
  }

  const content = h('div', { class: 'fl-rc' },
    h('div', { class: 'fl-rc-colors' }, findCtl.el, swapBtn, replCtl.el),
    chips,
    h('div', { class: 'fl-rc-opts' }, tolF.el, scopeF.el),
    countEl, noteEl);
  // keep the readout honest if pixels/structure change underneath (e.g. undo via shortcut)
  const offs = [bus.on('pixels:changed', schedule), bus.on('doc:changed', schedule), bus.on('selection:changed', schedule),
    bus.on('layer:active', schedule), bus.on('frame:active', schedule)];
  openDialog({
    title: 'Replace color', width: '520px', content,
    buttons: [{ label: 'Cancel' }, { label: 'Replace', primary: true, onClick: apply }],
    onClose: () => { if (raf) cancelAnimationFrame(raf); raf = -1; offs.forEach((off) => off()); },
  });
  update();
}

// ---------------------------------------------------------------------------------------------
// Commands: colour count
// ---------------------------------------------------------------------------------------------
function tally(u32) {
  const counts = new Map();
  let clear = 0;
  if (!u32) return { counts, clear };
  let last = -1, run = 0;
  for (let i = 0; i <= u32.length; i++) {
    const v = i < u32.length ? u32[i] : -2;
    if (v === last) { run++; continue; }
    if (run) { if ((last >>> 24) === 0) clear += run; else counts.set(last, (counts.get(last) || 0) + run); }
    last = v; run = 1;
  }
  return { counts, clear };
}

function openColorCount() {
  if (!state.doc) return;
  const d = state.doc, n = d.width * d.height;
  const frame = tally(compositeFrame(d.activeFrame));
  const cel = tally(getCelIfExists(d, d.activeLayer, d.activeFrame));
  if (!getCelIfExists(d, d.activeLayer, d.activeFrame)) cel.clear = n;
  const pal = new Set(d.palette.map((c) => c >>> 0));
  const notInPal = [...frame.counts.keys()].filter((c) => !pal.has(c >>> 0)).length;
  const sorted = [...frame.counts].sort((a, b) => b[1] - a[1]);
  const SHOW = 128;
  const uniq = frame.counts.size;
  let dlg = null;
  const grid = sorted.length ? h('div', { class: 'fl-cc-grid', role: 'list' }, sorted.slice(0, SHOW).map(([c, k]) => h('button', {
    class: 'swatch fl-cc-sw', type: 'button', role: 'listitem',
    title: `${packedToHex(c >>> 0)} · ${fmt(k)} px — click to use as primary`,
    'aria-label': `${packedToHex(c >>> 0)}, ${fmt(k)} pixels`,
    on: { click: () => { setPrimary(c >>> 0); dlg?.close(); } },
  }, h('i', { style: { background: packedToCss(c >>> 0) } })))) : null;
  const fi = frameIndex(d.activeFrame);
  const row = (k, v) => [h('dt', {}, k), h('dd', {}, v)];
  const content = h('div', { class: 'fl-cc' },
    h('div', { class: 'fl-cc-hero' },
      h('span', { class: 'fl-cc-num' }, fmt(uniq)),
      h('span', { class: 'fl-cc-label' }, uniq === 1 ? 'unique color' : 'unique colors',
        h('br'), h('span', { class: 'fl-cc-sub' }, `Frame ${fi + 1} of ${d.frames.length} · visible layers`))),
    h('dl', { class: 'fl-cc-stats' },
      row('Active layer, this frame', `${fmt(cel.counts.size)} color${cel.counts.size === 1 ? '' : 's'}`),
      row('Transparent pixels', `${fmt(frame.clear)} of ${fmt(n)}`),
      row('Not in palette', fmt(notInPal))),
    grid,
    sorted.length > SHOW ? h('div', { class: 'fl-note' }, `+${fmt(sorted.length - SHOW)} more (showing the ${SHOW} most used)`) : null,
    !sorted.length ? h('div', { class: 'fl-note' }, 'This frame is empty.') : null);
  dlg = openDialog({ title: 'Color count', width: '420px', content, buttons: [{ label: 'Close', primary: true }] });
  // openDialog focuses the first control (a swatch); prefer the Close button so Enter/Esc both dismiss.
  requestAnimationFrame(() => dlg.el.querySelector('.dlg-foot .btn-primary')?.focus());
  return uniq;
}

// ---------------------------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------------------------
export function init() {
  registerTool({
    id: 'bucket', label: 'Paint bucket', icon: ICON_BUCKET, shortcut: 'G', group: 'fill', order: 10,
    cursor: 'crosshair',
    options: [
      { key: 'contiguous', label: 'Contiguous', type: 'toggle', default: true },
      { key: 'tolerance', label: 'Tolerance', type: 'range', min: 0, max: 100, step: 1, default: 0 },
      { key: 'sample', label: 'Sample', type: 'select', default: 'layer', choices: [{ value: 'layer', label: 'Layer' }, { value: 'merged', label: 'Merged' }] },
      { key: 'diagonal', label: 'Diagonal', type: 'toggle', default: false },
    ],
    onDown: bucketDown, onUp: bucketUp, onCancel: bucketCancel, onDeactivate: bucketCancel,
  });

  registerTool({
    id: 'gradient', label: 'Gradient', icon: ICON_GRADIENT, shortcut: 'F', group: 'fill', order: 20,
    cursor: 'crosshair',
    options: [
      { key: 'shape', label: 'Shape', type: 'select', default: 'linear', choices: [
        { value: 'linear', label: 'Linear' }, { value: 'radial', label: 'Radial' }, { value: 'diamond', label: 'Diamond' }] },
      { key: 'dither', label: 'Dither', type: 'select', default: 'bayer4', choices: [
        { value: 'none', label: 'None' }, { value: 'bayer2', label: 'Bayer 2×2' }, { value: 'bayer4', label: 'Bayer 4×4' }, { value: 'bayer8', label: 'Bayer 8×8' }] },
      { key: 'steps', label: 'Steps', type: 'range', min: 2, max: 16, step: 1, default: 8 },
      { key: 'paletteMode', label: 'Palette ramp', type: 'toggle', default: false },
      { key: 'sample', label: 'Sample', type: 'select', default: 'layer', choices: [{ value: 'layer', label: 'Layer' }, { value: 'merged', label: 'Merged' }] },
    ],
    onDown: gradientDown, onMove: gradientMove, onUp: gradientUp, onCancel: gradientCancel, onDeactivate: gradientCancel,
    drawOverlay: gradientOverlay,
  });

  registerTool({
    id: 'eyedropper', label: 'Eyedropper', icon: ICON_EYEDROPPER, shortcut: 'I', group: 'fill', order: 30,
    cursor: 'crosshair',
    options: [
      { key: 'sample', label: 'Sample', type: 'select', default: 'merged', choices: [{ value: 'merged', label: 'Merged' }, { value: 'layer', label: 'Layer' }] },
    ],
    onDown: eyeDown, onMove: eyeMove, onUp: eyeUp, onCancel: eyeCancel, onDeactivate: eyeCancel,
    drawOverlay: eyeOverlay,
  });

  registerCommand({
    id: 'image.replaceColor', label: 'Replace color…', icon: ICON_REPLACE,
    keywords: 'replace swap recolor colour find tolerance', run: openReplaceColor, enabled: () => !!state.doc,
  });
  registerCommand({
    id: 'image.colorCount', label: 'Color count…', hidden: true, keywords: 'unique colors count colours statistics',
    run: openColorCount, enabled: () => !!state.doc,
  });
  registerCommand({
    id: 'edit.fillSelection', label: 'Fill with primary color', shortcut: 'Alt+Backspace', icon: ICON_BUCKET,
    keywords: 'fill selection primary foreground bucket', run: () => fillSelectionWith(state.primary, 'Fill selection'),
    enabled: () => !!state.doc,
  });
  registerCommand({
    id: 'edit.fillSelectionSecondary', label: 'Fill with secondary color', shortcut: 'Mod+Backspace',
    keywords: 'fill selection secondary background bucket', run: () => fillSelectionWith(state.secondary, 'Fill selection'),
    enabled: () => !!state.doc,
  });

  addMenuItem('image', { command: 'image.replaceColor', group: 'color', order: 10 });
  // (image.colorCount stays out of the menu: Image ▸ Materials & color stats covers the same counts)
  addMenuItem('edit', { command: 'edit.fillSelection', group: 'fill', order: 10 });
  addMenuItem('edit', { command: 'edit.fillSelectionSecondary', group: 'fill', order: 20 });

  // A new document invalidates any in-flight gesture (history was cleared by setDoc).
  bus.on('doc:new', () => { grad = null; eye = null; });
}
