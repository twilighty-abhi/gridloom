// Shape tools: line (L), rectangle (R), ellipse (O), polygon (P) and curve.
//
// Every shape is first rasterised into a private marker buffer (1 = stroke, 2 = secondary fill) through
// paint.stamp, so brush size/shape, symmetry, tile wrap and the selection mask apply exactly like the
// pencil. The buffer is then composited onto the cel in one pass, so semi-transparent colours never
// compound where brush stamps overlap.
//
// line / rect / ellipse use the live pending-pixel preview (beginPixels → revertPending+redraw → endPixels).
// polygon / curve span several pointer gestures, so while they are being built they are previewed as a
// "ghost" image on the overlay and only written to the cel (one undo step) when committed. That way other
// actions in between (layer switch, undo, panel edits) can never commit a half-built shape.
import {
  state, bus, history, paint, registerTool, getToolOption, svgIcon, requestRender, activeCel,
  blendPixel, isTyping,
} from '../core/index.js';

const STROKE = 1, FILL2 = 2;
const PX1 = { size: 1, shape: 'square' };

const FILL_ICONS = {
  none: svgIcon('<rect x="5" y="5" width="14" height="14" rx="1.5"/>', { size: 16 }),
  same: svgIcon('<rect x="5" y="5" width="14" height="14" rx="1.5" fill="currentColor"/>', { size: 16 }),
  secondary: svgIcon('<rect x="5" y="5" width="14" height="14" rx="1.5"/><rect x="8.6" y="8.6" width="6.8" height="6.8" rx=".6" fill="currentColor" stroke="none" opacity=".45"/>', { size: 16 }),
};
// `icon` on a choice is optional sugar: renderers that ignore it fall back to the label.
const FILL_OPTION = () => ({
  key: 'fill', label: 'Fill', type: 'select', default: 'none',
  choices: [
    { value: 'none', label: 'Outline', icon: FILL_ICONS.none },
    { value: 'same', label: 'Filled', icon: FILL_ICONS.same },
    { value: 'secondary', label: 'Outline + 2nd', icon: FILL_ICONS.secondary },
  ],
});

const ICONS = {
  line: svgIcon('<path d="M6.5 17.5l11-11"/><rect x="3.5" y="17.5" width="3" height="3" rx=".4"/><rect x="17.5" y="3.5" width="3" height="3" rx=".4"/>'),
  rect: svgIcon('<rect x="4" y="5.5" width="16" height="13" rx="1"/>'),
  ellipse: svgIcon('<ellipse cx="12" cy="12" rx="8.5" ry="7"/>'),
  polygon: svgIcon('<path d="M12 3.8l8.2 6-3.1 9.7H6.9L3.8 9.8z"/>'),
  curve: svgIcon('<path d="M4.5 18.5Q12 1 19.5 18.5"/><rect x="2.5" y="17" width="3.2" height="3.2" rx=".4"/><rect x="18.3" y="17" width="3.2" height="3.2" rx=".4"/>'),
};

// =====================================================================================================
// Pure geometry helpers (exported for tests)
// =====================================================================================================
const sgn = (v) => (v < 0 ? -1 : 1);
const eq = (a, b) => a[0] === b[0] && a[1] === b[1];
/** Round half away from zero (mirror-symmetric, unlike Math.round). */
const rnd = (v) => (v >= 0 ? Math.floor(v + 0.5) : -Math.floor(-v + 0.5));

// Snap directions as (a = x run, b = y run), in tie-break priority order: 0°, 90°, 45°, 2:1, 1:2, 3:1, 1:3.
const SNAP_DIRS = [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2], [3, 1], [1, 3]];
/**
 * Pick the clean direction whose reachable end point is nearest to the pointer offset (adx, ady >= 0).
 * endFn(a, b, n) -> [ex, ey] = end offset of an n-segment run; nMin = smallest n allowed.
 * Comparing end POSITIONS (not raw angles) makes short drags snap the way pixel runs actually look.
 */
function pickSnap(adx, ady, endFn, nMin) {
  let best = null, bd = Infinity;
  const consider = (d, cand) => { if (d < bd - 1e-9) { bd = d; best = cand; } };
  for (const [a, b] of SNAP_DIRS) {
    if (b === 0) { consider(ady, { a, b, n: 0, end: [adx, 0] }); continue; }
    if (a === 0) { consider(adx, { a, b, n: 0, end: [0, ady] }); continue; }
    const n0 = Math.round((adx * a + ady * b) / (a * a + b * b));
    for (let n = Math.max(nMin, n0 - 1); n <= Math.max(nMin, n0 + 1); n++) {
      const end = endFn(a, b, n);
      consider(Math.hypot(end[0] - adx, end[1] - ady), { a, b, n, end });
    }
  }
  return best;
}

/** A perfectly regular pixel-art run: n segments of a×b pixels (one of a, b is 1). */
function cleanRun(x0, y0, sx, sy, a, b, n) {
  const pts = [];
  if (a >= b) { for (let k = 0; k < n; k++) for (let j = 0; j < a; j++) pts.push([x0 + sx * (k * a + j), y0 + sy * k * b]); }
  else { for (let k = 0; k < n; k++) for (let j = 0; j < b; j++) pts.push([x0 + sx * k * a, y0 + sy * (k * b + j)]); }
  return pts;
}

function mirrorThrough(pts, cx, cy) {
  const out = pts.slice();
  for (const [x, y] of pts) out.push([2 * cx - x, 2 * cy - y]);
  return out;
}

/** Line pixels for a drag. shift = snap to clean angles/ratios, alt = from the centre.
 *  Returns { pts, a, b } where a, b are the visual end points. */
export function linePixels(x0, y0, x1, y1, shift = false, alt = false) {
  const dx = x1 - x0, dy = y1 - y0;
  if (!shift || (!dx && !dy)) {
    const half = paint.linePoints(x0, y0, x1, y1);
    return alt ? { pts: mirrorThrough(half, x0, y0), a: [2 * x0 - x1, 2 * y0 - y1], b: [x1, y1] } : { pts: half, a: [x0, y0], b: [x1, y1] };
  }
  const sx = sgn(dx), sy = sgn(dy), adx = Math.abs(dx), ady = Math.abs(dy);
  // Clean runs: from the anchor, n segments end at (n*a-1, n*b-1); from the centre (2n+1 segments,
  // the centre is the first pixel of the middle segment) they end at ((n+1)*a-1, (n+1)*b-1).
  const d = alt
    ? pickSnap(adx, ady, (a, b, n) => [(n + 1) * a - 1, (n + 1) * b - 1], 0)
    : pickSnap(adx, ady, (a, b, n) => [n * a - 1, n * b - 1], 1);
  if (d.a === 0 || d.b === 0) {
    const ex = x0 + sx * d.end[0], ey = y0 + sy * d.end[1];
    const half = paint.linePoints(x0, y0, ex, ey);
    return alt ? { pts: mirrorThrough(half, x0, y0), a: [2 * x0 - ex, 2 * y0 - ey], b: [ex, ey] } : { pts: half, a: [x0, y0], b: [ex, ey] };
  }
  const pts = alt
    ? cleanRun(x0 - sx * d.n * d.a, y0 - sy * d.n * d.b, sx, sy, d.a, d.b, 2 * d.n + 1)
    : cleanRun(x0, y0, sx, sy, d.a, d.b, d.n);
  return { pts, a: pts[0], b: pts[pts.length - 1] };
}

/** Snap an end point relative to an anchor (polygon edges, the curve's chord): vertices land on
 *  whole multiples of the clean ratio so the edge between them is a regular run. */
export function snapEnd(x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0;
  if (!dx && !dy) return [x1, y1];
  const d = pickSnap(Math.abs(dx), Math.abs(dy), (a, b, n) => [n * a, n * b], 1);
  return [x0 + sgn(dx) * d.end[0], y0 + sgn(dy) * d.end[1]];
}

/** Bounding box {l,t,r,b} (inclusive) for a rect/ellipse drag. */
export function dragBox(x0, y0, x1, y1, shift = false, alt = false) {
  let dx = x1 - x0, dy = y1 - y0;
  if (shift) { const s = Math.max(Math.abs(dx), Math.abs(dy)); dx = sgn(dx) * s; dy = sgn(dy) * s; }
  if (alt) { const ax = Math.abs(dx), ay = Math.abs(dy); return { l: x0 - ax, t: y0 - ay, r: x0 + ax, b: y0 + ay }; }
  return { l: Math.min(x0, x0 + dx), t: Math.min(y0, y0 + dy), r: Math.max(x0, x0 + dx), b: Math.max(y0, y0 + dy) };
}

// ---- rounded corners ----
const profileCache = new Map();
/** Corner inset per row (row 0 = outermost) for pixel-art corner radius r. Symmetric about the diagonal,
 *  and every radius step produces a visibly different corner. */
export function cornerProfile(r) {
  if (r <= 0) return [];
  if (profileCache.has(r)) return profileCache.get(r);
  const thr = r * r + (r <= 6 ? 0.3 : 0.5) * r;
  const out = [];
  for (let i = 0; i < r; i++) {
    let n = 0;
    for (let j = 0; j < r; j++) if ((r - j) ** 2 + (r - i) ** 2 > thr) n = j + 1;
    out.push(n);
  }
  while (out.length && out[out.length - 1] === 0) out.pop();
  profileCache.set(r, out);
  return out;
}
/** Clamp the radius so opposite corners never meet in a single-pixel point (a fully rounded rect
 *  becomes a clean pill / circle-like shape). */
export function effectiveRadius(r, w, h) {
  const m = Math.min(w, h);
  if (m < 3) return 0;
  const maxInset = Math.max(1, Math.floor((m - 2) / 2));
  r = Math.max(0, Math.min(16, r | 0));
  while (r > 0 && cornerProfile(r)[0] > maxInset) r--;
  return r;
}

/** Row spans { top, lo[], hi[] } of a (rounded) rectangle. */
export function rectRows(box, radius = 0) {
  const w = box.r - box.l + 1, h = box.b - box.t + 1;
  const prof = cornerProfile(effectiveRadius(radius, w, h));
  const lo = new Array(h), hi = new Array(h);
  for (let i = 0; i < h; i++) {
    const k = Math.min(i, h - 1 - i);
    const ins = k < prof.length ? prof[k] : 0;
    lo[i] = box.l + ins; hi[i] = box.r - ins;
  }
  return { top: box.t, lo, hi };
}

// ---- ellipse: A. Zingl's integer ellipse-in-rectangle (handles odd and even sizes, exact bbox) ----
function zinglEllipse(x0, y0, x1, y1, plot) {
  let a = Math.abs(x1 - x0), b = Math.abs(y1 - y0), b1 = b & 1;
  let dx = 4 * (1 - a) * b * b, dy = 4 * (b1 + 1) * a * a;
  let err = dx + dy + b1 * a * a, e2;
  if (x0 > x1) { x0 = x1; x1 += a; }
  if (y0 > y1) y0 = y1;
  y0 += (b + 1) >> 1; y1 = y0 - b1;
  a *= 8 * a; b1 = 8 * b * b;
  do {
    plot(x1, y0); plot(x0, y0); plot(x0, y1); plot(x1, y1);
    e2 = 2 * err;
    if (e2 <= dy) { y0++; y1--; err += dy += a; }
    if (e2 >= dx || 2 * err > dy) { x0++; x1--; err += dx += b1; }
  } while (x0 <= x1);
  while (y0 - y1 <= b) { // flat ellipses: finish the tips
    plot(x0 - 1, y0); plot(x1 + 1, y0++); plot(x0 - 1, y1); plot(x1 + 1, y1--);
  }
}

/** Row spans of the ellipse inscribed in box. */
export function ellipseRows(box) {
  const w = box.r - box.l + 1, h = box.b - box.t + 1;
  const lo = new Array(h).fill(Infinity), hi = new Array(h).fill(-Infinity);
  zinglEllipse(0, 0, w - 1, h - 1, (x, y) => {
    if (y < 0 || y >= h || x < 0 || x >= w) return;
    if (x < lo[y]) lo[y] = x;
    if (x > hi[y]) hi[y] = x;
  });
  for (let i = 0; i < h; i++) { lo[i] += box.l; hi[i] += box.l; }
  return { top: box.t, lo, hi };
}

/** Thin 8-connected outline of a row-convex shape: pixels with a 4-neighbour outside the shape. */
export function rowsOutline({ top, lo, hi }) {
  const pts = [], H = lo.length;
  for (let i = 0; i < H; i++) {
    const a = lo[i], b = hi[i];
    if (!(a <= b)) continue;
    const pa = i > 0 ? lo[i - 1] : Infinity, pb = i > 0 ? hi[i - 1] : -Infinity;
    const qa = i < H - 1 ? lo[i + 1] : Infinity, qb = i < H - 1 ? hi[i + 1] : -Infinity;
    const ia = Math.max(pa, qa, a + 1), ib = Math.min(pb, qb, b - 1); // interior run of this row
    const y = top + i;
    if (ia > ib) { for (let x = a; x <= b; x++) pts.push([x, y]); }
    else { for (let x = a; x < ia; x++) pts.push([x, y]); for (let x = ib + 1; x <= b; x++) pts.push([x, y]); }
  }
  return pts;
}

function rowsSpans({ top, lo, hi }) {
  const spans = [];
  for (let i = 0; i < lo.length; i++) if (lo[i] <= hi[i]) spans.push([top + i, lo[i], hi[i]]);
  return spans;
}

// ---- polygon ----
function dedupeVerts(V, closed) {
  const out = [];
  for (const v of V) if (!out.length || !eq(out[out.length - 1], v)) out.push(v);
  if (closed) while (out.length > 1 && eq(out[0], out[out.length - 1])) out.pop();
  return out;
}

function edgesPixels(V, closed) {
  if (V.length === 1) return [V[0].slice()];
  const pts = [];
  const n = V.length, m = closed && n > 2 ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const p = V[i], q = V[(i + 1) % n];
    for (const pt of paint.linePoints(p[0], p[1], q[0], q[1])) pts.push(pt);
  }
  return pts;
}

/** Even-odd scanline fill of a closed polygon (vertices at pixel centres). */
export function polygonSpans(V) {
  const n = V.length, spans = [];
  if (n < 3) return spans;
  let ymin = Infinity, ymax = -Infinity;
  for (const v of V) { if (v[1] < ymin) ymin = v[1]; if (v[1] > ymax) ymax = v[1]; }
  if (!state.wrap && state.doc) { ymin = Math.max(ymin, 0); ymax = Math.min(ymax, state.doc.height - 1); }
  const xs = [];
  for (let y = ymin; y <= ymax; y++) {
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const p = V[i], q = V[(i + 1) % n];
      if ((p[1] <= y && q[1] > y) || (q[1] <= y && p[1] > y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.ceil(xs[k] - 1e-9), xb = Math.floor(xs[k + 1] + 1e-9);
      if (xa <= xb) spans.push([y, xa, xb]);
    }
  }
  return spans;
}

// ---- quadratic Bézier → connected, pixel-perfect steps ----
function pushPerfect(out, p) {
  const n = out.length;
  if (n && out[n - 1][0] === p[0] && out[n - 1][1] === p[1]) return;
  out.push(p);
  const k = out.length;
  if (k >= 3) {
    const a = out[k - 3], c = out[k - 1];
    if (Math.abs(a[0] - c[0]) === 1 && Math.abs(a[1] - c[1]) === 1) out.splice(k - 2, 1); // drop the L corner
  }
}
export function curvePixels(p0, c, p2) {
  const len = Math.hypot(c[0] - p0[0], c[1] - p0[1]) + Math.hypot(p2[0] - c[0], p2[1] - c[1]);
  const steps = Math.max(4, Math.ceil(len * 1.5));
  // Sample each half from its own end point with mirror-symmetric rounding, so symmetric arches stay symmetric.
  // Offset from the half's own end point: B(t) - A = 2ut(C - A) + t²(B - A). For a mirrored half this is
  // the exact negation (bit for bit), so ties at .5 round the same way on both sides.
  const half = (A, B) => {
    const pts = [], cx = c[0] - A[0], cy = c[1] - A[1], bx = B[0] - A[0], by = B[1] - A[1];
    for (let i = 0; i <= steps; i++) {
      const t = (0.5 * i) / steps, k = 2 * (1 - t) * t, t2 = t * t;
      pts.push([A[0] + rnd(k * cx + t2 * bx), A[1] + rnd(k * cy + t2 * by)]);
    }
    return pts;
  };
  // Each half is connected and cleaned of L corners walking from its own end point toward the apex, so
  // the (direction-dependent) corner choice mirrors too; then the halves are joined at the apex.
  const build = (A, B) => {
    const out = [];
    for (const p of half(A, B)) {
      const last = out[out.length - 1];
      if (last && (Math.abs(p[0] - last[0]) > 1 || Math.abs(p[1] - last[1]) > 1)) {
        const seg = paint.linePoints(last[0], last[1], p[0], p[1]);
        for (let k = 1; k < seg.length; k++) pushPerfect(out, seg[k]);
      } else pushPerfect(out, p);
    }
    return out;
  };
  const out = build(p0, p2), back = build(p2, p0);
  for (let i = back.length - 1; i >= 0; i--) {
    const p = back[i], last = out[out.length - 1];
    if (Math.abs(p[0] - last[0]) > 1 || Math.abs(p[1] - last[1]) > 1) {
      const seg = paint.linePoints(last[0], last[1], p[0], p[1]);
      for (let k = 1; k < seg.length; k++) pushPerfect(out, seg[k]);
    } else pushPerfect(out, p);
  }
  return out;
}

// =====================================================================================================
// Rasterising into the marker buffer and onto cels
// =====================================================================================================
let scratch = null;
function freshScratch() {
  const n = state.doc.width * state.doc.height;
  if (!scratch || scratch.length !== n) scratch = new Uint8Array(n); else scratch.fill(0);
  return scratch;
}

/** Mark a horizontal run of fill pixels with the same mirror/wrap/selection rules as a 1px paint.stamp. */
function markSpan(buf, y, xa, xb, m) {
  const { width: w, height: h } = state.doc;
  if (xa > xb) return;
  if (!state.wrap) {
    if (y < 0 || y >= h) return; // mirrors of off-canvas pixels are off-canvas too
    if (xa < 0) xa = 0;
    if (xb > w - 1) xb = w - 1;
    if (xa > xb) return;
    if (!state.selection) { // fast path: whole runs (+ their mirror images)
      const sx = state.symmetry.x, sy = state.symmetry.y;
      buf.fill(m, y * w + xa, y * w + xb + 1);
      if (sx) buf.fill(m, y * w + (w - 1 - xb), y * w + (w - 1 - xa) + 1);
      if (sy) {
        const yy = h - 1 - y;
        buf.fill(m, yy * w + xa, yy * w + xb + 1);
        if (sx) buf.fill(m, yy * w + (w - 1 - xb), yy * w + (w - 1 - xa) + 1);
      }
      return;
    }
  } else if (xb - xa >= w) { xa = 0; xb = w - 1; }
  for (let x = xa; x <= xb; x++) paint.stamp(buf, x, y, m, PX1); // symmetry + wrap + selection
}

/** plan = { fill: [[y,xa,xb]...] | null, fillPts: [[x,y]...] | null, fillMarker, stroke: [[x,y]...] } */
function rasterize(plan) {
  const buf = freshScratch();
  const fm = plan.fillMarker || STROKE;
  if (plan.fill) for (const [y, xa, xb] of plan.fill) markSpan(buf, y, xa, xb, fm);
  if (plan.fillPts) for (const [x, y] of plan.fillPts) markSpan(buf, y, x, x, fm);
  for (const [x, y] of plan.stroke) paint.stamp(buf, x, y, STROKE); // brush footprint, symmetry, wrap, selection
  return buf;
}

const isPartial = (c) => { const a = c >>> 24; return a > 0 && a < 255; };
function applyToCel(cel, buf, c1, c2) {
  c1 >>>= 0; c2 >>>= 0;
  const b1 = isPartial(c1), b2 = isPartial(c2);
  for (let i = 0, n = Math.min(buf.length, cel.length); i < n; i++) {
    const m = buf[i];
    if (m === 0) continue;
    if (m === STROKE) cel[i] = b1 ? blendPixel(cel[i], c1) : c1;
    else cel[i] = b2 ? blendPixel(cel[i], c2) : c2;
  }
}

function fillMode(toolId) {
  const v = getToolOption(toolId, 'fill');
  return v === 'same' || v === 'secondary' ? v : 'none';
}

function rowsPlan(rows, mode) {
  return {
    fill: mode !== 'none' ? rowsSpans(rows) : null,
    fillMarker: mode === 'secondary' ? FILL2 : STROKE,
    stroke: rowsOutline(rows),
  };
}

export function polygonPlan(V, closed, mode) {
  V = dedupeVerts(V, closed);
  const plan = { fill: null, fillPts: null, fillMarker: mode === 'secondary' ? FILL2 : STROKE, stroke: V.length ? edgesPixels(V, closed) : [] };
  if (mode !== 'none' && V.length >= 3) {
    plan.fill = polygonSpans(V);
    plan.fillPts = edgesPixels(V, true);
  }
  return plan;
}

// =====================================================================================================
// Ghost overlay (polygon / curve previews)
// =====================================================================================================
const ghost = { canvas: null, ctx: null, img: null, u32: null, on: false };
function buildGhost(buf, c1, c2) {
  const { width: w, height: h } = state.doc;
  if (!ghost.canvas) { ghost.canvas = document.createElement('canvas'); }
  if (ghost.canvas.width !== w || ghost.canvas.height !== h || !ghost.img) {
    ghost.canvas.width = w; ghost.canvas.height = h;
    ghost.ctx = ghost.canvas.getContext('2d');
    ghost.img = ghost.ctx.createImageData(w, h);
    ghost.u32 = new Uint32Array(ghost.img.data.buffer);
  }
  const u32 = ghost.u32;
  u32.fill(0);
  const erase = (i) => ((((i % w) + Math.floor(i / w)) & 1) ? 0xc8a0a0a0 : 0xc8e6e6e6) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    const m = buf[i];
    if (!m) continue;
    const c = m === STROKE ? c1 : c2;
    u32[i] = (c >>> 24) === 0 ? erase(i) : c >>> 0;
  }
  ghost.ctx.putImageData(ghost.img, 0, 0);
  ghost.on = true;
}
function clearGhost() { ghost.on = false; }
function drawGhost(g, vp) {
  if (!ghost.on || !ghost.canvas || !state.doc) return;
  const { width: w, height: h } = state.doc;
  if (ghost.canvas.width !== w || ghost.canvas.height !== h) return;
  const [ax, ay] = vp.toScreen(0, 0), [bx, by] = vp.toScreen(w, h);
  g.save();
  g.imageSmoothingEnabled = false;
  g.drawImage(ghost.canvas, ax, ay, bx - ax, by - ay);
  g.restore();
}

// =====================================================================================================
// Overlay drawing helpers (screen space)
// =====================================================================================================
const fmt = (v) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));
/** "18 px · 45°": length in pixels along the line's major axis (what a pixel artist counts), angle CCW from +x. */
function lineLabel(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let deg = (Math.atan2(-dy, dx) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  if (deg >= 359.95) deg = 0;
  return `${Math.max(Math.abs(dx), Math.abs(dy)) + 1} px · ${fmt(deg)}°`;
}

function pill(g, vp, sx, sy, text) {
  g.save();
  g.font = '500 11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const tw = Math.ceil(g.measureText(text).width);
  const w = tw + 14, h = 20, gap = 14;
  let x = Math.round(sx + gap), y = Math.round(sy + gap);
  if (x + w > vp.width - 4) x = Math.round(sx - gap - w);
  if (y + h > vp.height - 4) y = Math.round(sy - gap - h);
  x = Math.max(4, Math.min(x, vp.width - w - 4));
  y = Math.max(4, Math.min(y, vp.height - h - 4));
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, h / 2);
  else { const r = h / 2; g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  g.fillStyle = 'rgba(18,18,22,0.88)';
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.16)';
  g.lineWidth = 1;
  g.stroke();
  g.fillStyle = '#ffffff';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(text, x + 7, y + h / 2 + 0.5);
  g.restore();
}

function cellCenter(vp, x, y) {
  const [sx, sy] = vp.toScreen(x, y), [ex, ey] = vp.toScreen(x + 1, y + 1);
  return [(sx + ex) / 2, (sy + ey) / 2];
}
function handle(g, cx, cy, size, fill) {
  const s = Math.round(size), x = Math.round(cx - s / 2) + 0.5, y = Math.round(cy - s / 2) + 0.5;
  g.fillStyle = fill;
  g.fillRect(x, y, s, s);
  g.strokeStyle = 'rgba(15,15,18,0.9)';
  g.lineWidth = 1;
  g.strokeRect(x, y, s, s);
}
function dashed(g, pts, color = 'rgba(255,255,255,0.9)') {
  if (pts.length < 2) return;
  g.save();
  g.lineWidth = 1;
  g.setLineDash([4, 3]);
  g.strokeStyle = 'rgba(15,15,18,0.7)';
  g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
  g.lineDashOffset = 3.5;
  g.strokeStyle = color;
  g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
  g.restore();
}
const pointerScreen = (vp, fx, fy) => vp.toScreen(fx, fy);
const fxOf = (e) => (Number.isFinite(e.fx) ? e.fx : e.x + 0.5);
const fyOf = (e) => (Number.isFinite(e.fy) ? e.fy : e.y + 0.5);

// =====================================================================================================
// Drag tools: line / rect / ellipse (pending-pixel live preview)
// =====================================================================================================
let drag = null; // { id, x0, y0, x1, y1, fx, fy, shift, alt, c1, c2, info }

const PLANS = {
  line(d) {
    const r = linePixels(d.x0, d.y0, d.x1, d.y1, d.shift, d.alt);
    d.info = lineLabel(r.a, r.b);
    return { fill: null, stroke: r.pts };
  },
  rect(d) {
    const box = dragBox(d.x0, d.y0, d.x1, d.y1, d.shift, d.alt);
    d.info = `${box.r - box.l + 1} × ${box.b - box.t + 1}`;
    return rowsPlan(rectRows(box, getToolOption('rect', 'radius') | 0), fillMode('rect'));
  },
  ellipse(d) {
    const box = dragBox(d.x0, d.y0, d.x1, d.y1, d.shift, d.alt);
    d.info = `${box.r - box.l + 1} × ${box.b - box.t + 1}`;
    return rowsPlan(ellipseRows(box), fillMode('ellipse'));
  },
};
const LABELS = { line: 'Line', rect: 'Rectangle', ellipse: 'Ellipse' };

function dragDown(id, e) {
  if (drag) dragCancel();
  if (!state.doc || !paint.canEditActive()) return;
  drag = {
    id, x0: e.x, y0: e.y, x1: e.x, y1: e.y, fx: fxOf(e), fy: fyOf(e), shift: !!e.shift, alt: !!e.alt,
    c1: (e.color ?? state.primary) >>> 0, c2: (e.button === 2 ? state.primary : state.secondary) >>> 0, info: '',
  };
  history.beginPixels(LABELS[id]);
  dragRedraw();
}
function dragMove(id, e) {
  if (!drag || drag.id !== id) return;
  Object.assign(drag, { x1: e.x, y1: e.y, fx: fxOf(e), fy: fyOf(e), shift: !!e.shift, alt: !!e.alt });
  dragRedraw();
}
function dragUp(id, e) {
  if (!drag || drag.id !== id) return;
  dragMove(id, e);
  if (drag) history.endPixels();
  drag = null;
  requestRender();
}
function dragCancel() {
  if (!drag) return;
  drag = null;
  history.cancelPixels();
  requestRender();
}
function dragRedraw() {
  if (!drag) return;
  if (!history.isPending() || !state.doc) { drag = null; requestRender(); return; } // edit was ended elsewhere
  history.revertPending();
  const buf = rasterize(PLANS[drag.id](drag));
  applyToCel(activeCel(), buf, drag.c1, drag.c2);
  requestRender();
}

function dragTool(id, extra) {
  return {
    id, group: 'shape', usesBrush: true, cursor: 'crosshair', ...extra,
    onDown: (e) => dragDown(id, e),
    onMove: (e) => dragMove(id, e),
    onUp: (e) => dragUp(id, e),
    onCancel: () => { if (drag?.id === id) dragCancel(); },
    onDeactivate: () => { if (drag?.id === id) dragCancel(); },
    onKey(ev) {
      if (drag?.id === id && ev.key === 'Escape') { dragCancel(); return true; }
      return false;
    },
    drawOverlay(g, vp) {
      if (!drag || drag.id !== id || !drag.info) return;
      const [sx, sy] = pointerScreen(vp, drag.fx, drag.fy);
      pill(g, vp, sx, sy, drag.info);
    },
  };
}

// =====================================================================================================
// Polygon (multi-click, ghost preview)
// =====================================================================================================
let poly = null; // { verts, raw, cur, button, pressing, startedNow, lastUp, shift, fx, fy, touch }
const DBL_MS = 450;

const polyColors = () => {
  const p = poly?.button === 2;
  return [(p ? state.secondary : state.primary) >>> 0, (p ? state.primary : state.secondary) >>> 0];
};
function polyComputeCur() {
  const last = poly.verts[poly.verts.length - 1];
  if (!poly.pressing && polyCanClose({ x: poly.raw[0], y: poly.raw[1], fx: poly.fx, fy: poly.fy })) { poly.cur = poly.verts[0].slice(); return; }
  poly.cur = poly.shift && last ? snapEnd(last[0], last[1], poly.raw[0], poly.raw[1]) : poly.raw.slice();
}
function polyPoints() {
  const V = poly.verts.slice();
  if (!eq(V[V.length - 1], poly.cur)) V.push(poly.cur);
  return V;
}
function polyRefresh() {
  if (!poly || !state.doc) return;
  polyComputeCur();
  const V = polyPoints();
  const mode = fillMode('polygon');
  const plan = polygonPlan(V, false, mode);
  if (mode !== 'none' && V.length >= 3) { // preview the fill of the closed shape (its closing edge is dashed)
    const closed = polygonPlan(V, true, mode);
    plan.fill = closed.fill; plan.fillPts = closed.fillPts;
  }
  const [c1, c2] = polyColors();
  buildGhost(rasterize(plan), c1, c2);
  requestRender();
}
function polyReset() { poly = null; clearGhost(); requestRender(); }
function polyCancel() { if (poly) polyReset(); }
function polyCommit() {
  if (!poly) return;
  const V = dedupeVerts(poly.verts, true);
  if (V.length < 2) { polyReset(); return; }
  if (!paint.canEditActive()) return; // keep the shape; the user can unlock or press Esc
  const [c1, c2] = polyColors();
  const buf = rasterize(polygonPlan(V, true, fillMode('polygon')));
  polyReset();
  history.pixels('Polygon', () => applyToCel(activeCel(), buf, c1, c2));
}
function polyPop() {
  if (!poly || poly.pressing) return;
  if (poly.verts.length <= 1) { polyCancel(); return; }
  poly.verts.pop();
  polyRefresh();
}
function nearScreen(e, cell, touch) {
  if (e.x === cell[0] && e.y === cell[1]) return true;
  const z = state.view.zoom || 1, tol = touch ? 18 : 8;
  return Math.hypot((fxOf(e) - (cell[0] + 0.5)) * z, (fyOf(e) - (cell[1] + 0.5)) * z) <= tol;
}
function polyCanClose(e) {
  return poly && poly.verts.length >= 3 && nearScreen(e, poly.verts[0], poly.touch);
}

const polygonTool = {
  id: 'polygon', label: 'Polygon', icon: ICONS.polygon, shortcut: 'P', group: 'shape', order: 40, usesBrush: true,
  options: [FILL_OPTION()],
  onDown(e) {
    const now = performance.now();
    if (!poly) {
      if (!state.doc || !paint.canEditActive()) return;
      const p = [e.x, e.y];
      poly = {
        verts: [p], raw: p.slice(), cur: p.slice(), button: e.button, pressing: true, startedNow: true, lastUp: null,
        shift: !!e.shift, fx: fxOf(e), fy: fyOf(e), touch: e.pointerType === 'touch',
      };
      polyRefresh();
      return;
    }
    poly.shift = !!e.shift; poly.fx = fxOf(e); poly.fy = fyOf(e); poly.touch = e.pointerType === 'touch';
    const dbl = poly.lastUp && now - poly.lastUp.t < DBL_MS && nearScreen(e, poly.lastUp.p, poly.touch);
    if (dbl && poly.verts.length >= 2) { polyCommit(); return; }
    if (polyCanClose(e)) { polyCommit(); return; }
    poly.pressing = true;
    poly.raw = [e.x, e.y];
    polyRefresh();
  },
  onMove(e) {
    if (!poly?.pressing) return;
    poly.raw = [e.x, e.y]; poly.shift = !!e.shift; poly.fx = fxOf(e); poly.fy = fyOf(e);
    polyRefresh();
  },
  onUp(e) {
    if (!poly?.pressing) return;
    poly.raw = [e.x, e.y]; poly.shift = !!e.shift; poly.fx = fxOf(e); poly.fy = fyOf(e);
    polyComputeCur();
    poly.pressing = false;
    const p = poly.cur.slice();
    if (poly.startedNow) { poly.startedNow = false; if (!eq(p, poly.verts[0])) poly.verts.push(p); }
    else if (!eq(p, poly.verts[poly.verts.length - 1])) poly.verts.push(p);
    poly.lastUp = { t: performance.now(), p: [e.x, e.y] };
    polyRefresh();
  },
  onHover(e) {
    if (!poly || poly.pressing) return;
    poly.raw = [e.x, e.y]; poly.shift = !!e.shift; poly.fx = fxOf(e); poly.fy = fyOf(e);
    polyRefresh();
  },
  onCancel() {
    if (!poly?.pressing) return; // between clicks: Esc goes through onKey, tool switches through onDeactivate
    // An interrupted press (e.g. a pinch starting) only drops that click.
    if (poly.startedNow) polyCancel();
    else { poly.pressing = false; poly.raw = poly.verts[poly.verts.length - 1].slice(); polyRefresh(); }
  },
  // Temporary tool switches (Alt eyedropper, hold-to-pan) keep the polygon; a real switch discards it.
  onDeactivate() { if (poly) { poly.pressing = false; poly.suspended = true; clearGhost(); requestRender(); } },
  onActivate() { if (poly?.suspended) { poly.suspended = false; polyRefresh(); } },
  onKey(ev) {
    if (!poly || isTyping(ev)) return false;
    const k = ev.key;
    if (k === 'Escape') { polyCancel(); return true; }
    if (k === 'Enter') { polyCommit(); return true; }
    if (k === 'Backspace' || k === 'Delete') { polyPop(); return true; }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && k.toLowerCase() === 'z') { polyPop(); return true; }
    return false;
  },
  drawOverlay(g, vp) {
    if (!poly) return;
    drawGhost(g, vp);
    const V = polyPoints();
    if (V.length >= 3) dashed(g, [cellCenter(vp, ...poly.cur), cellCenter(vp, ...poly.verts[0])]);
    const closing = !poly.pressing && polyCanClose({ x: poly.raw[0], y: poly.raw[1], fx: poly.fx, fy: poly.fy });
    poly.verts.forEach((v, i) => {
      const [cx, cy] = cellCenter(vp, v[0], v[1]);
      if (i === 0 && closing) handle(g, cx, cy, 10, '#ff5b37');
      else handle(g, cx, cy, i === 0 ? 7 : 6, i === 0 ? '#ffd2c6' : '#ffffff');
    });
    const last = poly.pressing && poly.startedNow ? poly.verts[0] : poly.verts[poly.verts.length - 1];
    if (!eq(last, poly.cur)) {
      const [sx, sy] = pointerScreen(vp, poly.fx, poly.fy);
      pill(g, vp, sx, sy, closing ? 'Close shape' : lineLabel(last, poly.cur));
    }
  },
};

// =====================================================================================================
// Curve (drag a chord, release, move to bend, click to commit)
// =====================================================================================================
// Bending: the curve passes THROUGH the pointer. The pulled point's parameter t is the pointer's projection
// onto the chord (clamped so the ends stay stable) and the control point is solved so that B(t) = pointer.
// Shift pins t = 0.5 and keeps the pointer on the chord's perpendicular bisector -> symmetric arch.
// After the release the curve stays straight until the pointer leaves the release spot.
let curve = null; // { phase: 'drag'|'bend', p0, raw2, p2, rawM, live, release, c, m, t, pressing, prev, button, shift, fx, fy }
const BEND_START = 0.75; // cells the pointer must travel after release before bending starts

const curveColor = () => ((curve?.button === 2 ? state.secondary : state.primary) >>> 0);
function curveCompute() {
  if (curve.phase === 'drag') {
    curve.p2 = curve.shift ? snapEnd(curve.p0[0], curve.p0[1], curve.raw2[0], curve.raw2[1]) : curve.raw2.slice();
  }
  const P0 = curve.p0, P2 = curve.p2, mx = (P0[0] + P2[0]) / 2, my = (P0[1] + P2[1]) / 2;
  if (curve.phase === 'drag' || !curve.live) { curve.c = [mx, my]; curve.m = null; return; }
  const dx = P2[0] - P0[0], dy = P2[1] - P0[1], L2 = dx * dx + dy * dy;
  let M = curve.rawM.slice(), t;
  if (curve.shift && L2) {
    const L = Math.sqrt(L2), nx = -dy / L, ny = dx / L, d = (M[0] - mx) * nx + (M[1] - my) * ny;
    M = [mx + nx * d, my + ny * d]; t = 0.5;
  } else t = L2 ? Math.min(0.85, Math.max(0.15, ((M[0] - P0[0]) * dx + (M[1] - P0[1]) * dy) / L2)) : 0.5;
  const u = 1 - t, k = 2 * t * u;
  curve.c = [(M[0] - u * u * P0[0] - t * t * P2[0]) / k, (M[1] - u * u * P0[1] - t * t * P2[1]) / k];
  curve.m = M; curve.t = t;
}
function curvePlan() { return { fill: null, stroke: curvePixels(curve.p0, curve.c, curve.p2) }; }
function curveRefresh() {
  if (!curve || !state.doc) return;
  curveCompute();
  const c = curveColor();
  buildGhost(rasterize(curvePlan()), c, c);
  requestRender();
}
function curveReset() { curve = null; clearGhost(); requestRender(); }
function curveCancel() { if (curve) curveReset(); }
function curveCommit() {
  if (!curve) return;
  curveCompute();
  if (!paint.canEditActive()) return;
  const c = curveColor();
  const buf = rasterize(curvePlan());
  curveReset();
  history.pixels('Curve', () => applyToCel(activeCel(), buf, c, c));
}
function bendFrom(e) {
  const fx = fxOf(e), fy = fyOf(e);
  curve.shift = !!e.shift; curve.fx = fx; curve.fy = fy;
  if (!curve.live && Math.hypot(fx - curve.release[0], fy - curve.release[1]) < BEND_START) return;
  curve.live = true;
  curve.rawM = [fx - 0.5, fy - 0.5]; // cell-index space (pixel centres at integers)
}

const curveTool = {
  id: 'curve', label: 'Curve', icon: ICONS.curve, group: 'shape', order: 50, usesBrush: true, options: [],
  onDown(e) {
    if (!curve) {
      if (!state.doc || !paint.canEditActive()) return;
      const p = [e.x, e.y];
      curve = {
        phase: 'drag', p0: p, raw2: p.slice(), p2: p.slice(), rawM: null, live: false, release: null,
        c: p.slice(), m: null, t: 0.5, pressing: true, prev: null, button: e.button, shift: !!e.shift, fx: fxOf(e), fy: fyOf(e),
      };
      curveRefresh();
      return;
    }
    if (curve.phase === 'bend') {
      curve.pressing = true;
      curve.prev = { rawM: curve.rawM && curve.rawM.slice(), live: curve.live };
      bendFrom(e);
      curveRefresh();
    }
  },
  onMove(e) {
    if (!curve?.pressing) return;
    if (curve.phase === 'drag') { curve.raw2 = [e.x, e.y]; curve.shift = !!e.shift; curve.fx = fxOf(e); curve.fy = fyOf(e); }
    else bendFrom(e);
    curveRefresh();
  },
  onUp(e) {
    if (!curve?.pressing) return;
    curve.pressing = false;
    if (curve.phase === 'drag') {
      curve.raw2 = [e.x, e.y]; curve.shift = !!e.shift; curve.fx = fxOf(e); curve.fy = fyOf(e);
      curveCompute();
      if (eq(curve.p0, curve.p2)) { curveCancel(); return; } // a click without a drag: nothing to bend
      curve.phase = 'bend';
      curve.release = [fxOf(e), fyOf(e)];
      curve.live = false; curve.rawM = null;
      curveRefresh();
    } else {
      bendFrom(e);
      curveCommit();
    }
  },
  onHover(e) {
    if (!curve || curve.pressing || curve.phase !== 'bend') return;
    bendFrom(e);
    curveRefresh();
  },
  onCancel() {
    if (!curve?.pressing) return; // bend phase between presses: Esc via onKey, tool switch via onDeactivate
    if (curve.phase === 'drag') curveCancel();
    else { curve.pressing = false; if (curve.prev) { curve.rawM = curve.prev.rawM; curve.live = curve.prev.live; } curveRefresh(); }
  },
  onDeactivate() {
    if (!curve) return;
    if (curve.phase === 'drag') { curveCancel(); return; }
    curve.pressing = false; curve.suspended = true; clearGhost(); requestRender();
  },
  onActivate() { if (curve?.suspended) { curve.suspended = false; curveRefresh(); } },
  onKey(ev) {
    if (!curve || isTyping(ev)) return false;
    if (ev.key === 'Escape') { curveCancel(); return true; }
    if (ev.key === 'Enter') { if (curve.phase === 'bend' && !curve.pressing) curveCommit(); return true; }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'z') { curveCancel(); return true; }
    return false;
  },
  drawOverlay(g, vp) {
    if (!curve) return;
    drawGhost(g, vp);
    const a = cellCenter(vp, ...curve.p0), b = cellCenter(vp, ...curve.p2);
    if (curve.phase === 'bend') {
      // chord + the pull from the chord to the point the curve passes through (the handle)
      dashed(g, [a, b], 'rgba(255,255,255,0.75)');
      const t = curve.m ? curve.t : 0.5;
      const base = [curve.p0[0] + (curve.p2[0] - curve.p0[0]) * t, curve.p0[1] + (curve.p2[1] - curve.p0[1]) * t];
      const hm = curve.m || base;
      const [mx, my] = cellCenter(vp, hm[0], hm[1]);
      if (curve.m) dashed(g, [cellCenter(vp, base[0], base[1]), [mx, my]], 'rgba(255,255,255,0.75)');
      g.save();
      g.beginPath(); g.arc(mx, my, 5, 0, Math.PI * 2);
      g.fillStyle = '#ff5b37'; g.fill();
      g.lineWidth = 1.5; g.strokeStyle = '#ffffff'; g.stroke();
      g.restore();
    } else if (!eq(curve.p0, curve.p2)) {
      const [sx, sy] = pointerScreen(vp, curve.fx, curve.fy);
      pill(g, vp, sx, sy, lineLabel(curve.p0, curve.p2));
    }
    handle(g, a[0], a[1], 6, '#ffffff');
    handle(g, b[0], b[1], 6, '#ffffff');
  },
};

// =====================================================================================================
// Live modifier updates (Shift / Alt pressed or released mid-gesture without moving the pointer)
// =====================================================================================================
function onModifierKey(ev) {
  if (ev.key !== 'Shift' && ev.key !== 'Alt') return;
  if (drag) {
    if (ev.key === 'Alt') ev.preventDefault(); // keep the browser menu bar from grabbing focus mid-drag
    drag.shift = ev.shiftKey; drag.alt = ev.altKey;
    dragRedraw();
  } else if (poly && !poly.suspended && ev.key === 'Shift') {
    poly.shift = ev.shiftKey; polyRefresh();
  } else if (curve && !curve.suspended && ev.key === 'Shift') {
    curve.shift = ev.shiftKey; curveRefresh();
  }
}

// =====================================================================================================
export function init() {
  registerTool({
    ...dragTool('line'), label: 'Line', icon: ICONS.line, shortcut: 'L', order: 10, options: [],
  });
  registerTool({
    ...dragTool('rect'), label: 'Rectangle', icon: ICONS.rect, shortcut: 'R', order: 20,
    options: [FILL_OPTION(), { key: 'radius', label: 'Radius', type: 'range', min: 0, max: 16, step: 1, default: 0 }],
  });
  registerTool({
    ...dragTool('ellipse'), label: 'Ellipse', icon: ICONS.ellipse, shortcut: 'O', order: 30, options: [FILL_OPTION()],
  });
  registerTool(polygonTool);
  registerTool(curveTool);

  window.addEventListener('keydown', onModifierKey);
  window.addEventListener('keyup', onModifierKey);

  // A new document invalidates any shape in progress.
  bus.on('doc:new', () => { drag = null; polyCancel(); curveCancel(); });
  // A suspended polygon/curve survives only temporary tool switches.
  bus.on('tool:changed', ({ id, temporary } = {}) => {
    if (poly?.suspended && id !== 'polygon' && !temporary) polyReset();
    if (curve?.suspended && id !== 'curve' && !temporary) curveReset();
  });
  // Keep multi-step previews in sync with settings that change what would be painted.
  const resync = () => {
    if (poly && !poly.suspended) polyRefresh();
    if (curve && !curve.suspended) curveRefresh();
  };
  for (const ev of ['brush:changed', 'tooloptions:changed', 'color:changed', 'selection:changed']) bus.on(ev, resync);
  bus.on('doc:changed', () => {
    if (!state.doc) return;
    if (ghost.on && (ghost.canvas?.width !== state.doc.width || ghost.canvas?.height !== state.doc.height)) resync();
  });
}
